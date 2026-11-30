"""Regression tests covering Round-1 audit optimizations (Stages 1-5)."""
import hashlib
import io
from contextlib import contextmanager
from datetime import timedelta
from pathlib import Path
from types import SimpleNamespace

import pytest
from PIL import Image
from sqlalchemy import event, select

from app import tasks
from app.agent_query_memory import refine
from app.agent_runtime import strip_json_fence
from app.capacity import safe_decrement
from app.db import now
from app.evidence_access import is_truth
from app.models import Asset, Job, KnowledgeDocument, RetrievalEntry, Space, Upload
from test_lifecycle import create_dataset, upload


def _png_bytes(color=(12, 120, 220)):
    buf = io.BytesIO()
    Image.new("RGB", (32, 32), color).save(buf, "PNG")
    return buf.getvalue()


def test_compose_and_dockerfile_harden_proxy_and_worker_tmp():
    root = Path(__file__).resolve().parents[2]
    compose = (root / "deployment" / "compose.yml").read_text(encoding="utf-8")
    dockerfile = (root / "deployment" / "Dockerfile.api").read_text(encoding="utf-8")
    assert "'*'" not in compose
    assert '"*"' not in dockerfile
    assert "127.0.0.1,10.0.0.0/8,172.16.0.0/12,192.168.0.0/16" in compose
    assert "127.0.0.1,10.0.0.0/8,172.16.0.0/12,192.168.0.0/16" in dockerfile
    assert "worker_tmp:/tmp" in compose
    assert "vision_tmp:/tmp" in compose
    assert "requirements-prod.lock" in dockerfile
    prod_lock = (root / "backend" / "requirements-prod.lock").read_text(encoding="utf-8")
    assert "pytest==" not in prod_lock and "ruff==" not in prod_lock


def test_empty_text_file_sample_and_preview_succeed_without_negative_range(client, actors, app):
    owner = actors["owner"]
    _, version = create_dataset(client, owner, modality="text")
    empty = b""
    init = client.post(
        f"/api/v1/versions/{version['id']}/uploads",
        headers=owner["headers"],
        json={
            "filename": "empty.txt",
            "size": 0,
            "sha256": hashlib.sha256(empty).hexdigest(),
            "idempotency_key": "empty-text-preview-test",
        },
    )
    # Empty files are rejected at upload init (size >= 1) OR if present directly as 0-byte clean asset,
    # both downloads.preview and assistant_tools.sample_info must not pass end=-1 to storage.chunks.
    assert init.status_code in {201, 422}
    with app.state.db.Session() as db:
        key = f"uploads/{version['id']}/empty-asset-key"
        app.state.storage.put_bytes(key, b"")
        asset = Asset(
            version_id=version["id"],
            filename="empty.txt",
            object_key=key,
            size=0,
            sha256=hashlib.sha256(b"").hexdigest(),
            media_type="text/plain",
            status="clean",
            preview_allowed=True,
        )
        db.add(asset)
        db.commit()
        asset_id = asset.id

    preview = client.get(f"/api/v1/assets/{asset_id}/preview", headers=owner["headers"])
    assert preview.status_code == 200
    assert preview.json()["kind"] == "text"
    assert preview.json()["content"] == ""
    assert preview.headers.get("cache-control") == "no-store"

    from app.assistant_tools import sample_info
    from app.models import User

    with app.state.db.Session() as db:
        user = db.get(User, owner["id"])
        sample = sample_info(db, user, app.state.settings, app.state.storage, asset_id)
        assert sample["content"] == ""


def test_upload_part_runs_s3_io_outside_db_session(client, actors, app, monkeypatch):
    owner = actors["owner"]
    _, version = create_dataset(client, owner)
    data = b"col1,col2\n1,2\n"
    init = client.post(
        f"/api/v1/versions/{version['id']}/uploads",
        headers=owner["headers"],
        json={
            "filename": "concurrent.csv",
            "size": len(data),
            "sha256": hashlib.sha256(data).hexdigest(),
            "idempotency_key": "put-part-no-db-session",
        },
    )
    assert init.status_code == 201
    upload_id = init.json()["id"]

    active_sessions = set()
    original_factory = app.state.db.Session

    @contextmanager
    def tracked_session():
        with original_factory() as db:
            active_sessions.add(id(db))
            try:
                yield db
            finally:
                active_sessions.remove(id(db))

    monkeypatch.setattr(app.state.db, "Session", tracked_session)

    observed_during_put = []
    original_put_part = app.state.storage.put_part

    def wrapped_put_part(*args, **kwargs):
        observed_during_put.append(len(active_sessions))
        return original_put_part(*args, **kwargs)

    monkeypatch.setattr(app.state.storage, "put_part", wrapped_put_part)

    resp = client.put(f"/api/v1/uploads/{upload_id}/parts/1", headers=owner["headers"], content=data)
    assert resp.status_code == 200
    assert observed_during_put == [0], "storage.put_part must not run inside an active DB session/lock"


def test_safe_decrement_never_underflows_space_quota(app, actors):
    space_id = actors["owner"]["space_id"]
    with app.state.db.Session() as db:
        from sqlalchemy import update

        db.execute(update(Space).where(Space.id == space_id).values(reserved_bytes=100, used_bytes=50))
        db.commit()
        db.execute(
            update(Space)
            .where(Space.id == space_id)
            .values(
                reserved_bytes=safe_decrement(Space.reserved_bytes, 500),
                used_bytes=safe_decrement(Space.used_bytes, 500),
            )
        )
        db.commit()
        space = db.get(Space, space_id)
        assert space.reserved_bytes == 0 and space.used_bytes == 0


def test_safe_job_error_never_leaks_raw_english_exception_class():
    msg = tasks.safe_job_error(OSError("connection reset by peer"))
    assert "OSError" not in msg and "对象存储" in msg
    msg2 = tasks.safe_job_error(RuntimeError("internal stack secret"))
    assert "RuntimeError" not in msg2 and "internal stack secret" not in msg2


def test_agent_query_memory_bounds_size_without_assert():
    state = None
    for i in range(10):
        state = refine(state, f"另外符合内部质检规范_{i}_" + "甲" * 180, "catalog")
    import json

    assert len(json.dumps(state, ensure_ascii=False).encode()) < 8192
    assert state["needs_history_clarification"] is True


def test_strip_json_fence_strict_behavior():
    assert strip_json_fence('```json\n{"answer":"ok","version_ids":["a"]}\n```') == '{"answer":"ok","version_ids":["a"]}'
    assert strip_json_fence('{"answer":"ok"}') == '{"answer":"ok"}'
    # Must NOT extract JSON embedded in arbitrary prose (fail-closed)
    prose = 'Here is the answer: {"answer":"ok"}'
    assert strip_json_fence(prose) == prose


def test_vision_analyze_closes_every_pil_image(app, actors, monkeypatch):
    from app import vision

    owner = actors["owner"]
    _, version = create_dataset(client=None, owner=owner) if False else (None, None)
    closed = []

    class TrackedImage:
        size = (64, 64)

        def copy(self):
            return self

        def close(self):
            closed.append(True)

    asset = SimpleNamespace(id="a" * 32, filename="sample.png", sha256="b" * 64, size=100, status="clean")
    monkeypatch.setattr(vision, "configured", lambda s: None)
    monkeypatch.setattr(vision, "read_image", lambda a, st: TrackedImage())
    monkeypatch.setattr(
        vision,
        "predict",
        lambda img, s: (vision.Prediction(persons=[], truncated=False), {"seconds": 0.01}),
    )
    rows, prov = vision.analyze([asset], None, app.state.settings, lambda *a, **k: None)
    assert rows == [] and prov["images"] == 1
    assert closed == [True]


def test_worker_runtime_reuses_pool_when_initialized_and_disposes_when_standalone(app, monkeypatch):
    created, disposed = [], []
    fake_db = SimpleNamespace(engine=SimpleNamespace(dispose=lambda: disposed.append(True)))
    fake_storage = SimpleNamespace(close=lambda: None)

    monkeypatch.setattr(tasks, "get_settings", lambda: app.state.settings)
    monkeypatch.setattr(tasks, "Database", lambda *a: (created.append(True), fake_db)[1])
    monkeypatch.setattr(tasks, "make_storage", lambda *a: fake_storage)
    tasks._close_worker_runtime()

    # Without worker_process_init: standalone borrow owns & disposes per call.
    db1, st1, owned1 = tasks._borrow_task_resources(app.state.settings)
    assert owned1 is True
    tasks._release_task_resources(db1, st1, owned1)
    assert len(created) == 1 and len(disposed) == 1

    # With worker_process_init: multiple tasks reuse the exact same runtime without recreating/disposing.
    tasks._open_worker_runtime()
    db2, st2, owned2 = tasks._borrow_task_resources(app.state.settings)
    db3, st3, owned3 = tasks._borrow_task_resources(app.state.settings)
    assert owned2 is False and owned3 is False and db2 is db3
    tasks._release_task_resources(db2, st2, owned2)
    tasks._release_task_resources(db3, st3, owned3)
    assert len(created) == 2 and len(disposed) == 1

    tasks._close_worker_runtime()
    assert len(disposed) == 2


def test_bm25_scales_gracefully_above_max_entries_instead_of_413(client, actors, app):
    admin = actors["admin"]
    # Lower budget to 2 entries so 5 entries triggers Stage-1 bounded SQL pre-filter rather than HTTP 413.
    app.state.settings.retrieval_bm25_max_entries = 2
    app.state.settings.retrieval_lexical_mode = "bm25"
    with app.state.db.Session() as db:
        for i in range(5):
            doc = KnowledgeDocument(
                title=f"治理规范文档 {i}",
                body=f"这是关于数据集质量门槛与去重规范的第 {i} 篇说明文档，包含关键字 特殊检索标记。",
                author_id=admin["id"],
                status="published",
            )
            db.add(doc)
            db.flush()
            from app.retrieval_indexing import source_snapshot

            snap = source_snapshot(db, "knowledge", doc.id)
            db.add(
                RetrievalEntry(
                    kind="knowledge",
                    source_id=doc.id,
                    fingerprint=snap["fingerprint"],
                    model_revision=app.state.settings.retrieval_text_model,
                    title=doc.title,
                    section="正文",
                    body=doc.body,
                    source_revision=doc.revision,
                )
            )
        db.commit()

    resp = client.post("/api/v1/retrieval/knowledge/ask", headers=admin["headers"], json={"query": "特殊检索标记"})
    assert resp.status_code == 200, resp.text
    assert len(resp.json()["knowledge_citations"]) >= 1


def test_offset_upper_bound_enforced_on_list_endpoints(client, actors):
    headers = actors["owner"]["headers"]
    assert client.get("/api/v1/datasets", params={"offset": 60000}, headers=headers).status_code == 422
    assert client.get("/api/v1/retrieval/documents", params={"offset": 60000}, headers=headers).status_code == 422
    assert client.get("/api/v1/review-workbench", params={"offset": 60000}, headers=headers).status_code == 422


def test_is_truth_short_circuits_via_indexed_flag_without_json_scan(app, actors):
    owner = actors["owner"]
    with app.state.db.Session() as db:
        asset = Asset(
            version_id="v" * 32,
            filename="truth.json",
            object_key="uploads/v/truth-flag-test",
            size=10,
            sha256="c" * 64,
            status="clean",
            is_eval_truth=True,
        )
        queries = []

        def count_sql(conn, cursor, statement, *args):
            queries.append(statement)

        event.listen(app.state.db.engine, "before_cursor_execute", count_sql)
        try:
            assert is_truth(db, asset) is True
        finally:
            event.remove(app.state.db.engine, "before_cursor_execute", count_sql)
        assert queries == [], "is_truth should short-circuit on Asset.is_eval_truth with 0 SQL queries"


def test_retry_curate_re_reserves_space_quota(client, actors, app):
    owner = actors["owner"]
    _, version = create_dataset(client, owner)
    _, completed = upload(client, owner, version, data=b"a,b\n1,2\n")
    asset_id = completed["asset_id"]
    with app.state.db.Session() as db:
        asset = db.get(Asset, asset_id)
        space_id = owner["space_id"]
        job = Job(
            space_id=space_id,
            user_id=owner["id"],
            version_id=version["id"],
            kind="curate",
            status="failed",
            attempts=1,
            reserved_bytes=0,
            idempotency_key="retry-curate-quota-test",
            parameters={
                "input_assets": [{"id": asset.id, "size": asset.size, "sha256": asset.sha256}],
                "governance_options": {},
            },
        )
        db.add(job)
        db.commit()
        job_id = job.id
        before_reserved = db.get(Space, space_id).reserved_bytes

    app.state.settings.task_mode = "manual"
    resp = client.post(f"/api/v1/jobs/{job_id}/retry", headers=owner["headers"])
    assert resp.status_code == 200, resp.text
    with app.state.db.Session() as db:
        job = db.get(Job, job_id)
        space = db.get(Space, owner["space_id"])
        assert job.reserved_bytes > 0
        assert space.reserved_bytes == before_reserved + job.reserved_bytes


def test_vision_bbox_clamps_minor_vlm_edge_overshoot_and_rejects_invalid():
    from fastapi import HTTPException
    from app import object_vision, vision

    tpl = {
        "schema_version": 1,
        "name": "人物属性检测",
        "classes": [{"key": "person", "label": "人物", "description": ""}],
        "fields": [{"key": "gender", "label": "性别", "type": "enum", "options": ["男人", "女人"], "description": ""}],
    }
    raw = {
        "objects": [
            {"category": "person", "bbox": [875, 0, 1024, 974], "labels": {"gender": "男人"}},
            {"category": "person", "bbox": [-12, 5, 400, 1015], "labels": {"gender": "女人"}},
            # Completely off-frame overshoot box is dropped instead of failing the whole batch.
            {"category": "person", "bbox": [1005, 0, 1024, 500], "labels": {"gender": "男人"}},
        ],
        "truncated": False,
    }
    cleaned = object_vision.prediction(raw, tpl)
    assert len(cleaned["objects"]) == 2
    assert cleaned["objects"][0]["bbox"] == [875.0, 0.0, 1000.0, 974.0]
    assert cleaned["objects"][1]["bbox"] == [0.0, 5.0, 400.0, 1000.0]

    for bad_box in ([0, 0, 2000, 500], [-100, 0, 500, 500], [500, 100, 400, 800]):
        with pytest.raises(HTTPException) as exc:
            object_vision.prediction(
                {"objects": [{"category": "person", "bbox": bad_box, "labels": {"gender": "男人"}}], "truncated": False},
                tpl,
            )
        assert exc.value.status_code == 502

    normalized = vision._normalize_person_boxes(
        {
            "persons": [
                {"bbox": [875, 0, 1024, 974], "labels": {"hat": "no_hat", "sleeve": "short_sleeves", "upper_color": "white"}},
                {"bbox": [1005, 0, 1024, 500], "labels": {"hat": "no_hat", "sleeve": "short_sleeves", "upper_color": "white"}},
            ],
            "truncated": False,
        }
    )
    validated = vision.Prediction.model_validate(normalized)
    assert len(validated.persons) == 1
    assert validated.persons[0].bbox == [875.0, 0.0, 1000.0, 974.0]
    with pytest.raises(ValueError):
        vision.Prediction.model_validate(
            vision._normalize_person_boxes(
                {"persons": [{"bbox": [0, 0, 5000, 500], "labels": {"hat": "no_hat", "sleeve": "short_sleeves", "upper_color": "white"}}], "truncated": False}
            )
        )


def test_reviewer_can_tweak_and_approve_image_in_one_step(client, actors, app):
    from app.models import ImageReviewBatch, ImageReviewImage, ImageReviewItem, ImageReviewImageEvent, Membership, Space
    from app.db import now

    owner = actors["owner"]
    reviewer = actors["admin"]
    annotator = actors["reader"]
    # Add annotator and reviewer as active reviewer-capable members in owner's space.
    with app.state.db.Session() as db:
        org = db.scalar(select(Space).where(Space.id == owner["space_id"]))
        assert org is not None
        for uid in (annotator["id"], reviewer["id"]):
            mem = db.scalar(select(Membership).where(Membership.space_id == org.id, Membership.user_id == uid))
            if not mem:
                db.add(Membership(space_id=org.id, user_id=uid, role="reviewer", active=True))
            else:
                mem.role = "reviewer"
                mem.active = True
        db.commit()

    _, version = create_dataset(client, owner, modality="image")
    from PIL import Image
    import io
    buf = io.BytesIO()
    Image.new("RGB", (200, 200), (120, 140, 160)).save(buf, format="PNG")
    _, completed = upload(client, owner, version, name="person.png", data=buf.getvalue())
    asset_id = completed["asset_id"]
    with app.state.db.Session() as db:
        a = db.get(Asset, asset_id)
        a.status = "clean"
        batch = ImageReviewBatch(
            version_id=version["id"], creator_id=owner["id"], status="submitted",
            submitted_by_id=owner["id"], submitted_at=now(),
            provenance={"origin": "test", "model": "test"},
        )
        db.add(batch)
        db.flush()
        item1 = ImageReviewItem(
            batch_id=batch.id, asset_id=asset_id, person_key="1", width=200, height=200,
            predicted={}, status="submitted",
            annotation={"bbox": [10, 10, 80, 120], "labels": {"hat": "hat", "sleeve": "short_sleeves", "upper_color": "blue"}},
        )
        item2 = ImageReviewItem(
            batch_id=batch.id, asset_id=asset_id, person_key="2", width=200, height=200,
            predicted={}, status="submitted",
            annotation={"bbox": [100, 10, 50, 80], "labels": {"hat": "no_hat", "sleeve": "long_sleeves", "upper_color": "red"}},
        )
        db.add_all([item1, item2])
        db.flush()
        page = ImageReviewImage(
            batch_id=batch.id, asset_id=asset_id, width=200, height=200, status="pending",
            snapshot={},
        )
        db.add(page)
        db.commit()
        page_id, item1_id, batch_id = page.id, item1.id, batch.id

    # Annotator claims and submits the page.
    c1 = client.post(f"/api/v1/image-reviews/images/{page_id}/claim", headers=annotator["headers"]).json()
    sub = client.put(
        f"/api/v1/image-reviews/images/{page_id}",
        headers=annotator["headers"],
        json={
            "revision": c1["revision"],
            "claim_token": c1["claim_token"],
            "persons": [
                {"item_id": item1_id, "annotation": {"bbox": [10, 10, 80, 120], "labels": {"hat": "hat", "sleeve": "short_sleeves", "upper_color": "blue"}}},
                {"item_id": c1["items"][1]["id"], "annotation": {"bbox": [100, 10, 50, 80], "labels": {"hat": "no_hat", "sleeve": "long_sleeves", "upper_color": "red"}}},
            ],
        },
    )
    assert sub.status_code == 200, sub.text

    # Annotator still cannot self-approve even with edits.
    assert client.post(f"/api/v1/image-reviews/images/{page_id}/claim", headers=annotator["headers"]).status_code == 409

    # Reviewer claims, tweaks item1 sleeve->long_sleeves, drops item2 (false positive), adds a 3rd box, and approves in one step!
    c2 = client.post(f"/api/v1/image-reviews/images/{page_id}/claim", headers=reviewer["headers"]).json()
    app_resp = client.post(
        f"/api/v1/image-reviews/images/{page_id}/approve",
        headers=reviewer["headers"],
        json={
            "revision": c2["revision"],
            "claim_token": c2["claim_token"],
            "persons": [
                {"item_id": item1_id, "annotation": {"bbox": [12, 10, 80, 120], "labels": {"hat": "hat", "sleeve": "long_sleeves", "upper_color": "blue"}}},
                {"annotation": {"bbox": [120, 40, 60, 100], "labels": {"hat": "no_hat", "sleeve": "short_sleeves", "upper_color": "white"}}},
            ],
        },
    )
    assert app_resp.status_code == 200, app_resp.text
    payload = app_resp.json()
    assert payload["status"] == "approved"
    assert payload["snapshot"].get("reviewer_adjusted") is True
    by_status = {}
    for it in payload["items"]:
        by_status.setdefault(it["status"], []).append(it)
    assert len(by_status["approved"]) == 2
    assert len(by_status["excluded"]) == 1
    assert any(it["id"] == item1_id and it["annotation"]["labels"]["sleeve"] == "long_sleeves" for it in by_status["approved"])

    with app.state.db.Session() as db:
        assert db.get(ImageReviewBatch, batch_id).status == "completed"
        actions = [e.action for e in db.scalars(select(ImageReviewImageEvent).where(ImageReviewImageEvent.image_id == page_id)).all()]
        assert "approve_with_edits" in actions


def test_edit_dataset_visibility_on_draft_and_reject_after_submit(client, actors, app):
    from app.models import Version
    owner = actors["owner"]
    ds, version = create_dataset(client, owner)
    r = client.put(f"/api/v1/datasets/{ds['id']}/visibility", headers=owner["headers"], json={"visibility": "organization"})
    assert r.status_code == 200, r.text
    assert r.json()["visibility"] == "organization"

    # Private deployment must reject widening to public.
    app.state.settings.deployment = "private"
    assert client.put(f"/api/v1/datasets/{ds['id']}/visibility", headers=owner["headers"], json={"visibility": "public"}).status_code == 400
    app.state.settings.deployment = "public"

    # Frozen version (pending_review) must reject visibility changes.
    with app.state.db.Session() as db:
        v = db.get(Version, version["id"])
        v.status = "pending_review"
        db.commit()
    assert client.put(f"/api/v1/datasets/{ds['id']}/visibility", headers=owner["headers"], json={"visibility": "private"}).status_code == 409


def test_quality_v2_image_metrics_bounded_summary_and_detail_endpoint(client, actors, app):
    import io
    from PIL import Image, ImageDraw
    from app.models import QualityReport

    owner = actors["owner"]
    stranger = actors["stranger"]
    _, version = create_dataset(client, owner, modality="image")

    # 1) Normal sharp 256x256 image with high-contrast checkerboard
    sharp = Image.new("RGB", (256, 256), (220, 220, 220))
    draw = ImageDraw.Draw(sharp)
    for y in range(0, 256, 16):
        for x in range(0, 256, 16):
            if (x // 16 + y // 16) % 2 == 0:
                draw.rectangle([x, y, x + 15, y + 15], fill=(20, 20, 20))
    b_sharp = io.BytesIO()
    sharp.save(b_sharp, format="PNG")
    sharp_bytes = b_sharp.getvalue()

    # 2) Low-res + dark + solid-color 64x64 image
    dark_small = Image.new("RGB", (64, 64), (5, 5, 5))
    b_dark = io.BytesIO()
    dark_small.save(b_dark, format="PNG")

    upload(client, owner, version, name="sharp_1.png", data=sharp_bytes)
    upload(client, owner, version, name="sharp_dup.png", data=sharp_bytes)
    upload(client, owner, version, name="dark_small.png", data=b_dark.getvalue())

    job = client.post(
        "/api/v1/jobs",
        headers=owner["headers"],
        json={"version_id": version["id"], "kind": "quality", "idempotency_key": "q-v2-test"},
    )
    assert job.status_code == 201, job.text

    detail = client.get(f"/api/v1/versions/{version['id']}/quality-report", headers=owner["headers"])
    assert detail.status_code == 200, detail.text
    summary = detail.json()["summary"]
    assert summary["method"] == "rules-v2"
    assert "assets" not in summary
    assert summary["total"] == 3 and summary["passed"] == 3 and summary["duplicate_files"] == 1
    assert summary["malware_reused"] == 3
    img_prof = summary["image_profile"]
    assert img_prof["count"] == 3
    assert img_prof["width_min"] == 64 and img_prof["width_max"] == 256
    assert img_prof["warnings"]["low_resolution"] == 1
    assert img_prof["warnings"]["too_dark"] == 1
    assert img_prof["warnings"]["low_contrast"] == 1
    flagged_names = {row["filename"]: set(row["flags"]) for row in summary["flagged_samples"]}
    assert "duplicate" in flagged_names["sharp_dup.png"]
    assert {"low_resolution", "too_dark", "low_contrast"} <= flagged_names["dark_small.png"]

    # Unauthorized user cannot read detailed quality report.
    assert client.get(f"/api/v1/versions/{version['id']}/quality-report", headers=stranger["headers"]).status_code in {403, 404}
    with app.state.db.Session() as db:
        qr = db.scalar(select(QualityReport).where(QualityReport.version_id == version["id"]))
        assert qr is not None and "assets" not in qr.summary


def test_jobs_compact_metadata_filters_asset_search_and_reconcile_skips_missing_collections(client, actors, app):
    from app.retrieval_indexing import reconcile_orphans

    owner = actors["owner"]
    ds, version = create_dataset(client, owner, modality="text")
    upload(client, owner, version, name="alpha_notes.csv", data=b"a,b\n1,2\n")
    upload(client, owner, version, name="beta_log.csv", data=b"a,b\n3,4\n")

    # Asset search & status filter
    found = client.get(f"/api/v1/versions/{version['id']}/assets?q=alpha&status=clean", headers=owner["headers"])
    assert found.status_code == 200, found.text
    assert found.json()["total"] == 1
    assert found.json()["items"][0]["filename"] == "alpha_notes.csv"
    empty = client.get(f"/api/v1/versions/{version['id']}/assets?status=rejected", headers=owner["headers"])
    assert empty.status_code == 200 and empty.json()["total"] == 0

    # Create a convert job and a package job
    conv = client.post(
        "/api/v1/jobs",
        headers=owner["headers"],
        json={"version_id": version["id"], "kind": "convert", "target_format": "json", "idempotency_key": "batch1-conv"},
    )
    assert conv.status_code == 201, conv.text
    pkg = client.post(
        "/api/v1/jobs",
        headers=owner["headers"],
        json={"version_id": version["id"], "kind": "package", "idempotency_key": "batch1-pkg"},
    )
    assert pkg.status_code == 201, pkg.text

    # Compact jobs list returns dataset metadata, target_format, and supports kind/status filters
    compact = client.get("/api/v1/jobs?compact=true&kind=convert&status=completed", headers=owner["headers"])
    assert compact.status_code == 200, compact.text
    items = compact.json()["items"]
    assert len(items) >= 1
    row = items[0]
    assert row["dataset_id"] == ds["id"]
    assert row["dataset_name"] == ds["name"]
    assert row["version_number"] == version["number"]
    assert row["result"]["target_format"] == "json"
    assert row["result"].get("version_id")

    # Non-compact jobs list still works cleanly via two-step ID-first query
    full_list = client.get("/api/v1/jobs?kind=package", headers=owner["headers"])
    assert full_list.status_code == 200 and len(full_list.json()) >= 1

    # reconcile_orphans skips collections not listed by Qdrant (no 404 scroll spam)
    scrolled = []

    class FakeIndex:
        def collection(self, kind):
            return f"dp_{kind}_test"

        def list_collections(self):
            return {"dp_catalog_test"}

        def scroll(self, kind, offset=None):
            scrolled.append(kind)
            return [], None

        def delete(self, kind, ids):
            pass

    app.state.settings.retrieval_enabled = True
    try:
        reconcile_orphans(app.state.db, app.state.settings, index=FakeIndex())
    finally:
        app.state.settings.retrieval_enabled = False
    assert scrolled == ["catalog"]


def test_admin_pagination_search_and_retrieval_index_counts(client, actors, app):
    import io
    from PIL import Image

    admin = actors["admin"]
    owner = actors["owner"]
    ds, version = create_dataset(client, owner, modality="image")

    buf = io.BytesIO()
    Image.new("RGB", (160, 160), (90, 120, 150)).save(buf, format="PNG")
    upload(client, owner, version, name="probe_img.png", data=buf.getvalue())

    # Admin paged & search endpoints
    ds_paged = client.get(f"/api/v1/admin/datasets?paged=true&limit=10&q={ds['name']}", headers=admin["headers"])
    assert ds_paged.status_code == 200, ds_paged.text
    body = ds_paged.json()
    assert body["total"] >= 1
    assert any(item["id"] == ds["id"] for item in body["items"])

    users_paged = client.get("/api/v1/admin/users?paged=true&limit=2&offset=0", headers=admin["headers"])
    assert users_paged.status_code == 200, users_paged.text
    assert len(users_paged.json()["items"]) <= 2
    assert users_paged.json()["total"] >= 2

    # Legacy non-paged admin list stays backwards compatible
    legacy_spaces = client.get("/api/v1/admin/spaces", headers=admin["headers"])
    assert legacy_spaces.status_code == 200 and isinstance(legacy_spaces.json(), list)

    # Retrieval index status returns indexed_images & total_images counts
    idx = client.get(f"/api/v1/retrieval/versions/{version['id']}/index", headers=owner["headers"])
    assert idx.status_code == 200, idx.text
    assert idx.json()["total_images"] == 1
    assert idx.json()["indexed_images"] == 0
