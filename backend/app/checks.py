import codecs
"""【学习标注：文件安全与基础质量】检查恶意文件、扩展名、真实格式、结构和敏感信息。"""
import csv
import hashlib
import json
import mimetypes
import re
import socket
import statistics
import struct
import tempfile
import zipfile
from collections import Counter
from pathlib import Path

from PIL import Image, ImageFilter, ImageStat

SUPPORTED = {"txt", "md", "csv", "json", "jsonl", "png", "jpg", "jpeg", "webp", "wav", "mp3", "mp4", "webm", "pdf", "docx"}
TEXT = {"txt", "md", "csv", "json", "jsonl"}
DOCUMENTS = TEXT | {'pdf', 'docx'}
MODALITY_FORMATS = {
    'text': DOCUMENTS, 'tabular': {'csv','json','jsonl'},
    'image': DOCUMENTS | {'png','jpg','jpeg','webp'},
    'audio': DOCUMENTS | {'wav','mp3'}, 'video': DOCUMENTS | {'mp4','webm'},
    'multimodal': SUPPORTED,
}

def require_modality(modality, filename):
    from .common import require
    names={'text':'文本','tabular':'表格','image':'图像','audio':'音频','video':'视频','multimodal':'多模态'}
    extension=Path(filename).suffix.lower().lstrip('.')
    require(extension in MODALITY_FORMATS.get(modality,set()),
        f'文件格式 .{extension} 不符合{names.get(modality,modality)}数据集；请选择匹配的数据类型或多模态数据集',422)
# 数字段不得从资产 ID / SHA 的十六进制词中间截取，否则随机 ID 会偶发被当作手机号。
PII = re.compile(r"(?<![\da-fA-F])1[3-9]\d{9}(?![\da-fA-F])|(?<![\da-fA-F])\d{17}[\dXx](?![\da-fA-F])|[\w.+-]+@[\w.-]+\.[A-Za-z]{2,}")


def analyze_image_quality(decoded):
    """Lightweight pure-Pillow image quality diagnostics (no model dependency)."""
    width, height = decoded.size
    mode = decoded.mode
    exif = decoded.getexif() if hasattr(decoded, "getexif") else None
    orientation = int(exif.get(274, 1)) if exif else 1
    sample = decoded.convert("L")
    try:
        sample.thumbnail((256, 256))
        stat = ImageStat.Stat(sample)
        mean_luma = round(float(stat.mean[0]), 2)
        std_luma = round(float(stat.stddev[0]), 2)
        edges = sample.filter(ImageFilter.FIND_EDGES)
        try:
            sharpness = round(float(ImageStat.Stat(edges).rms[0]), 2)
        finally:
            edges.close()
    finally:
        sample.close()
    flags = []
    if min(width, height) < 128:
        flags.append("low_resolution")
    if max(width / max(1, height), height / max(1, width)) > 4.0:
        flags.append("extreme_aspect")
    if mean_luma < 25.0:
        flags.append("too_dark")
    elif mean_luma > 240.0:
        flags.append("too_bright")
    if std_luma < 8.0:
        flags.append("low_contrast")
    if sharpness < 12.0:
        flags.append("blurry")
    return {
        "mode": mode,
        "exif_rotated": orientation not in (0, 1),
        "mean_luma": mean_luma,
        "std_luma": std_luma,
        "sharpness": sharpness,
        "flags": flags,
    }


def inspect_asset(asset, storage, settings, heartbeat=lambda: None, *, skip_malware=False, image_metrics=False):
    """Stream original bytes once; never persist detected sensitive values in reports."""
    ext = Path(asset.filename).suffix.lower().lstrip(".")
    if ext not in SUPPORTED:
        return {"status": "rejected", "format": "unsupported", "reason": "首期尚未验证该格式", "coverage": 0}
    digest, length, sensitive = hashlib.sha256(), 0, False
    malware = False
    tail = b""
    sock = None
    run_clamav = settings.scan_mode == "clamav" and not skip_malware
    if run_clamav:
        if asset.size > settings.malware_max_bytes:
            raise RuntimeError("文件超过病毒扫描容量；保持隔离，请拆分文件或配置更大的扫描服务")
        sock = socket.create_connection((settings.clamav_host, settings.clamav_port), timeout=30)
        sock.sendall(b"zINSTREAM\0")
    try:
        with tempfile.TemporaryFile() as staged:
            decoder = codecs.getincrementaldecoder("utf-8")("strict") if ext in TEXT else None
            for chunk in storage.chunks(asset.object_key):
                heartbeat()
                length += len(chunk)
                if length > asset.size:
                    return {"status": "rejected", "integrity": "failed", "coverage": 0}
                digest.update(chunk)
                staged.write(chunk)
                combined = tail + chunk
                malware |= b"EICAR-STANDARD-ANTIVIRUS-TEST-FILE" in combined
                if decoder:
                    # Detection is a conservative rule check, not a complete DLP classifier.
                    sensitive |= bool(PII.search(combined.decode("utf-8", errors="ignore")))
                    decoder.decode(chunk)
                tail = combined[-256:]
                if sock:
                    sock.sendall(struct.pack(">I", len(chunk)) + chunk)
            if decoder:
                decoder.decode(b"", final=True)
            if sock:
                sock.sendall(b"\x00\x00\x00\x00")
                response = bytearray()
                while not response.endswith(b"\0") and len(response) < 4096:
                    block = sock.recv(1024)
                    if not block:
                        break
                    response.extend(block)
                result = bytes(response).decode(errors="replace").strip("\0\n")
                if "Heuristics.Limits.Exceeded" in result:
                    raise RuntimeError("病毒扫描达到容量或递归限制，检查不完整")
                if result.endswith(" FOUND"):
                    malware = True
                elif not result.endswith(" OK"):
                    raise RuntimeError("病毒检查服务未返回有效结果")
            valid_checksum = digest.hexdigest() == asset.sha256 and length == asset.size
            staged.seek(0)
            structure = inspect_format(staged, ext, length, image_metrics=image_metrics)
            rejected = not valid_checksum or malware or sensitive or structure.get("status") != "passed"
            return {"status": "rejected" if rejected else "clean", "integrity": "passed" if valid_checksum else "failed",
                    "malware": "detected" if malware else "passed",
                    "malware_method": "reused_clean_scan" if skip_malware else settings.scan_mode,
                    "sensitive": "flagged" if sensitive else "not_detected",
                    "sensitive_method": "text-regex-v2" if ext in TEXT else "not_checked_binary",
                    "structure": structure, "coverage": 1,
                    "media_type": mimetypes.guess_type(asset.filename)[0] or "application/octet-stream"}
    finally:
        if sock:
            sock.close()


def inspect_format(stream, ext, length, *, image_metrics=False):
    result = {"status": "passed", "rows": None, "empty_values": 0, "method": "structure-v1"}
    try:
        if ext in {"csv", "jsonl", "txt", "md"}:
            import io
            text = io.TextIOWrapper(stream, encoding="utf-8", newline="")
            try:
                rows = 0
                if ext == "csv":
                    reader = csv.reader(text, strict=True)
                    header = next(reader)
                    if not header:
                        raise ValueError("CSV 缺少表头")
                    for row in reader:
                        if len(row) != len(header):
                            raise ValueError("CSV 列数与表头不一致")
                        rows += 1
                        result["empty_values"] += sum(not value.strip() for value in row)
                    result["columns"] = header[:100]
                else:
                    for line in text:
                        if len(line) > 8 * 1024**2:
                            raise ValueError("单条记录超出 8MB 限制")
                        if ext == "jsonl" and line.strip():
                            item = json.loads(line)
                            if not isinstance(item, dict):
                                raise ValueError("JSONL 每行必须是 JSON 对象")
                            if "messages" in item and not (isinstance(item["messages"], list) and
                                all(isinstance(m, dict) and m.get("role") in {"system", "user", "assistant", "tool"}
                                    and isinstance(m.get("content"), str) for m in item["messages"])):
                                raise ValueError("对话标注结构无效")
                        rows += bool(line.strip())
                result["rows"] = rows
            finally:
                text.detach()
        elif ext == "json":
            if length > 64 * 1024**2:
                return {"status": "not_checked", "reason": "JSON 超过 64MB，请使用流式 JSONL"}
            item = json.load(stream)
            result["rows"] = len(item) if isinstance(item, list) else 1
            if isinstance(item, dict) and "annotations" in item:
                if not isinstance(item["annotations"], list) or not isinstance(item.get("images"), list):
                    raise ValueError("标注数据结构无效")
                result["annotation"] = "coco-structure"
        elif ext in {"png", "jpg", "jpeg", "webp"}:
            with Image.open(stream) as image:
                if image.width * image.height > 40_000_000:
                    raise ValueError("图像像素总数超出 4000 万上限")
                expected = {"png": "PNG", "jpg": "JPEG", "jpeg": "JPEG", "webp": "WEBP"}[ext]
                if image.format != expected:
                    raise ValueError("图像扩展名与真实格式不匹配")
                result["dimensions"] = [image.width, image.height]
                if getattr(image, "n_frames", 1) != 1:
                    raise ValueError("暂不支持动态图像")
                image.verify()
            # verify() checks containers; JPEG pixel data can still be truncated.
            # Reopen with the same bounded dimensions and decode without altering originals.
            stream.seek(0)
            with Image.open(stream) as decoded:
                decoded.load()
                result["format"] = decoded.format
                if image_metrics:
                    result["image_quality"] = analyze_image_quality(decoded)
            result["method"] = "image-full-decode-v2"
        elif ext == "docx":
            with zipfile.ZipFile(stream) as archive:
                infos = archive.infolist()
                if len(infos) > 10000 or sum(i.file_size for i in infos) > 256 * 1024**2:
                    raise ValueError("文档解压后体积或文件数超出限制")
                if "word/document.xml" not in archive.namelist():
                    raise ValueError("DOCX 文档结构无效")
                if any(i.filename.lower().endswith("vbaproject.bin") for i in infos):
                    raise ValueError("暂不支持包含宏的文档")
                result["method"] = "docx-container"
        else:
            head = stream.read(32)
            signatures = {"pdf": head.startswith(b"%PDF-"), "wav": head[:4] == b"RIFF" and head[8:12] == b"WAVE",
                          "mp3": head[:3] == b"ID3" or (len(head) > 1 and head[0] == 255 and head[1] & 224 == 224),
                          "mp4": head[4:8] == b"ftyp", "webm": head[:4] == b"\x1aE\xdf\xa3"}
            if not signatures.get(ext, False):
                raise ValueError("文件特征头与扩展名不匹配")
            result["method"] = "signature-only"
    except (ValueError, UnicodeError, csv.Error, StopIteration, OSError, zipfile.BadZipFile,Image.DecompressionBombError) as exc:
        msg = str(exc) if isinstance(exc, ValueError) and any("\u4e00" <= c <= "\u9fff" for c in str(exc)) else None
        result = {"status": "failed", "reason": msg or "文件格式或结构校验未通过"}
    return result


def summarize_quality_report(assets, scanned, *, max_flagged=100):
    """Aggregate bounded quality statistics without storing per-file blobs for clean assets."""
    sha_counts = Counter(a.sha256 for a in assets)
    duplicate_files = sum(count - 1 for count in sha_counts.values() if count > 1)
    seen_sha = set()
    widths, heights, sharp_vals, luma_vals = [], [], [], []
    formats, modes = Counter(), Counter()
    warning_counts = Counter({k: 0 for k in ("low_resolution", "extreme_aspect", "too_dark", "too_bright", "low_contrast", "blurry")})
    exif_rotated = 0
    flagged = []
    malware_reused = 0
    for asset in assets:
        entry = scanned.get(asset.id, {})
        if entry.get("malware_method") == "reused_clean_scan":
            malware_reused += 1
        structure = entry.get("structure") or {}
        dims = structure.get("dimensions")
        iq = structure.get("image_quality")
        if dims and len(dims) == 2:
            widths.append(int(dims[0]))
            heights.append(int(dims[1]))
            if structure.get("format"):
                formats[str(structure["format"])] += 1
        flags = []
        reason = None
        if entry.get("status") == "rejected":
            flags.append("failed")
            if entry.get("integrity") == "failed":
                reason = "SHA-256 或文件大小与入库记录不一致"
            elif entry.get("malware") == "detected":
                reason = "检测到恶意文件特征"
            elif entry.get("sensitive") == "flagged":
                reason = "文本检测到疑似敏感信息（手机号/身份证/邮箱）"
            else:
                reason = structure.get("reason") or "文件格式或结构校验未通过"
        if asset.sha256 in seen_sha:
            flags.append("duplicate")
        else:
            seen_sha.add(asset.sha256)
        if iq:
            modes[str(iq.get("mode", "unknown"))] += 1
            if iq.get("exif_rotated"):
                exif_rotated += 1
            sharp_vals.append(float(iq["sharpness"]))
            luma_vals.append(float(iq["mean_luma"]))
            for flag in iq.get("flags", []):
                warning_counts[flag] += 1
                flags.append(flag)
        if flags:
            flagged.append({
                "asset_id": asset.id,
                "filename": asset.filename,
                "status": entry.get("status", "unknown"),
                "flags": flags,
                "reason": reason,
                "dimensions": dims,
                "size": asset.size,
                "sharpness": iq.get("sharpness") if iq else None,
                "mean_luma": iq.get("mean_luma") if iq else None,
            })
    # Prioritize hard failures first, then duplicates, then soft image warnings.
    flagged.sort(key=lambda r: (0 if "failed" in r["flags"] else 1 if "duplicate" in r["flags"] else 2, r["filename"]))
    image_profile = None
    if widths:
        image_profile = {
            "count": len(widths),
            "formats": dict(formats),
            "modes": dict(modes),
            "exif_rotated": exif_rotated,
            "width_min": min(widths),
            "width_median": int(statistics.median(widths)),
            "width_max": max(widths),
            "height_min": min(heights),
            "height_median": int(statistics.median(heights)),
            "height_max": max(heights),
            "avg_sharpness": round(sum(sharp_vals) / len(sharp_vals), 2) if sharp_vals else None,
            "avg_luma": round(sum(luma_vals) / len(luma_vals), 2) if luma_vals else None,
            "warnings": dict(warning_counts),
        }
    return {
        "method": "rules-v2",
        "model": None,
        "total": len(assets),
        "checked": sum(x.get("coverage", 0) for x in scanned.values()),
        "passed": sum(x.get("status") == "clean" for x in scanned.values()),
        "failed": sum(x.get("status") == "rejected" for x in scanned.values()),
        "duplicate_files": duplicate_files,
        "malware_reused": malware_reused,
        "image_profile": image_profile,
        "flagged_total": len(flagged),
        "flagged_truncated": len(flagged) > max_flagged,
        "flagged_samples": flagged[:max_flagged],
        "not_checked": ["语义准确率评分", "图像内文字/二进制敏感信息识别"],
    }
