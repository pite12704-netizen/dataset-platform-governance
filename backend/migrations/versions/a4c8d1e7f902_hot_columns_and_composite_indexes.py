"""add hot indexed columns and composite indexes for sweep, truth isolation, and grants

Revision ID: a4c8d1e7f902
Revises: 8f3a9c1e5b20
Create Date: 2026-11-29 11:55:00.000000
"""
from alembic import op
import sqlalchemy as sa

revision = "a4c8d1e7f902"
down_revision = "8f3a9c1e5b20"
branch_labels = None
depends_on = None


def upgrade():
    op.add_column("assets", sa.Column("is_eval_truth", sa.Boolean(), nullable=False, server_default="0"))
    op.create_index("ix_asset_version_status", "assets", ["version_id", "status"], unique=False)
    op.create_index(op.f("ix_evaluation_sets_truth_asset_id"), "evaluation_sets", ["truth_asset_id"], unique=False)
    op.create_index("ix_upload_status_expires", "uploads", ["status", "expires_at"], unique=False)
    op.create_index("ix_upload_version_status", "uploads", ["version_id", "status"], unique=False)
    op.create_index("ix_grant_version_user", "grants", ["version_id", "user_id", "revoked_at", "expires_at"], unique=False)
    op.create_index("ix_grant_version_project", "grants", ["version_id", "project_id", "revoked_at", "expires_at"], unique=False)

    op.add_column("jobs", sa.Column("needs_cleanup", sa.Boolean(), nullable=False, server_default="0"))
    op.add_column("jobs", sa.Column("parent_plan_id", sa.String(length=32), nullable=True))
    op.create_index(op.f("ix_jobs_parent_plan_id"), "jobs", ["parent_plan_id"], unique=False)
    op.create_index("ix_job_status_lease", "jobs", ["status", "lease_until"], unique=False)
    op.create_index("ix_job_user_created", "jobs", ["user_id", "created_at"], unique=False)
    op.create_index("ix_job_needs_cleanup", "jobs", ["needs_cleanup", "created_at"], unique=False)
    op.create_index("ix_job_artifact_expiry", "jobs", ["artifact_bytes", "artifact_expires_at"], unique=False)

    op.create_index("ix_audit_space_created", "audits", ["space_id", "created_at"], unique=False)
    op.create_index("ix_agent_run_conv_status_created", "agent_runs", ["conversation_id", "status", "created_at"], unique=False)
    op.create_index("ix_agent_run_user_status_created", "agent_runs", ["user_id", "status", "created_at"], unique=False)
    op.create_index("ix_gov_report_version_kind_status", "governance_reports", ["version_id", "kind", "status", "created_at"], unique=False)
    op.create_index("ix_mail_pending", "mail_outbox", ["sent_at", "attempts", "next_attempt_at"], unique=False)

    # Backfill explicit hot columns from existing JSON metadata on MySQL/SQLite.
    bind = op.get_bind()
    if bind.dialect.name == "mysql":
        op.execute(sa.text("""
            UPDATE assets SET is_eval_truth = 1
            WHERE id IN (SELECT truth_asset_id FROM evaluation_sets WHERE truth_asset_id IS NOT NULL)
               OR id IN (SELECT JSON_UNQUOTE(JSON_EXTRACT(parameters, '$.governance_options.truth_asset_id'))
                         FROM jobs WHERE kind = 'evaluate' AND JSON_EXTRACT(parameters, '$.governance_options.truth_asset_id') IS NOT NULL)
               OR id IN (SELECT JSON_UNQUOTE(JSON_EXTRACT(summary, '$.truth_asset_id'))
                         FROM governance_reports WHERE kind = 'evaluate' AND JSON_EXTRACT(summary, '$.truth_asset_id') IS NOT NULL)
        """))
        op.execute(sa.text("""
            UPDATE jobs SET needs_cleanup = 1
            WHERE (status IN ('failed', 'cancelled') AND JSON_EXTRACT(parameters, '$.cleanup_attempts') IS NOT NULL)
               OR (kind = 'thumbnail' AND JSON_EXTRACT(parameters, '$.thumbnail_cleanup_tokens') IS NOT NULL)
        """))
        op.execute(sa.text("""
            UPDATE jobs SET parent_plan_id = JSON_UNQUOTE(JSON_EXTRACT(parameters, '$.parent_plan_id'))
            WHERE kind = 'vision' AND JSON_EXTRACT(parameters, '$.parent_plan_id') IS NOT NULL
        """))


def downgrade():
    op.drop_index("ix_mail_pending", table_name="mail_outbox")
    op.drop_index("ix_gov_report_version_kind_status", table_name="governance_reports")
    op.drop_index("ix_agent_run_user_status_created", table_name="agent_runs")
    op.drop_index("ix_agent_run_conv_status_created", table_name="agent_runs")
    op.drop_index("ix_audit_space_created", table_name="audits")
    op.drop_index("ix_job_artifact_expiry", table_name="jobs")
    op.drop_index("ix_job_needs_cleanup", table_name="jobs")
    op.drop_index("ix_job_user_created", table_name="jobs")
    op.drop_index("ix_job_status_lease", table_name="jobs")
    op.drop_index(op.f("ix_jobs_parent_plan_id"), table_name="jobs")
    op.drop_column("jobs", "parent_plan_id")
    op.drop_column("jobs", "needs_cleanup")
    op.drop_index("ix_grant_version_project", table_name="grants")
    op.drop_index("ix_grant_version_user", table_name="grants")
    op.drop_index("ix_upload_version_status", table_name="uploads")
    op.drop_index("ix_upload_status_expires", table_name="uploads")
    op.drop_index(op.f("ix_evaluation_sets_truth_asset_id"), table_name="evaluation_sets")
    op.drop_index("ix_asset_version_status", table_name="assets")
    op.drop_column("assets", "is_eval_truth")
