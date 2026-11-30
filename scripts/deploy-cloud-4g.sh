#!/usr/bin/env bash
# 2核 4GiB 公网云主机（Ubuntu 22.04 + Docker）一键部署脚本
# 用法：
#   1) 首次部署 / 更新重启：
#      sudo bash scripts/deploy-cloud-4g.sh mydataset.top
#   2) 开启公网邮箱验证码自助注册（支持 QQ / 163 等 SMTP）：
#      sudo bash scripts/deploy-cloud-4g.sh enable-smtp smtp.qq.com 465 你的邮箱@qq.com
#      sudo bash scripts/deploy-cloud-4g.sh enable-smtp smtp.163.com 465 你的邮箱@163.com
#   3) 创建管理员或演示账号：
#      sudo bash scripts/deploy-cloud-4g.sh create-user admin admin@mydataset.top 管理员 --admin
#      sudo bash scripts/deploy-cloud-4g.sh create-user demo demo@mydataset.top 面试体验账号
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "$0")/.." && pwd)"
cd "$ROOT_DIR"

COMPOSE_ARGS=(
  docker compose
  --env-file deployment/compose.cloud.env.local
  -f deployment/compose.yml
)
if [[ -f deployment/secrets/smtp_password ]]; then
  COMPOSE_ARGS+=(-f deployment/compose.smtp.yml)
fi
COMPOSE_ARGS+=(-f deployment/compose.cloud-4g.yml)

if [[ "${1:-}" == "enable-smtp" ]]; then
  shift
  SMTP_HOST="${1:?Usage: enable-smtp <smtp_host> <port> <email>}"
  SMTP_PORT="${2:?Usage: enable-smtp <smtp_host> <port> <email>}"
  SMTP_EMAIL="${3:?Usage: enable-smtp <smtp_host> <port> <email>}"
  if [[ ! -f deployment/service.cloud.env.local || ! -f deployment/compose.cloud.env.local ]]; then
    echo "请先执行主部署命令: sudo bash scripts/deploy-cloud-4g.sh mydataset.top"
    exit 1
  fi
  read -r -s -p "请输入 ${SMTP_EMAIL} 的 SMTP 邮箱授权码（输入时不显示）: " SMTP_PASS
  echo ""
  if [[ -z "$SMTP_PASS" ]]; then
    echo "授权码不能为空"; exit 1
  fi
  mkdir -p deployment/secrets
  chmod 755 deployment/secrets
  printf '%s' "$SMTP_PASS" > deployment/secrets/smtp_password
  chmod 644 deployment/secrets/smtp_password
  unset SMTP_PASS

  python3 - "$SMTP_HOST" "$SMTP_PORT" "$SMTP_EMAIL" <<'PY'
import sys
from pathlib import Path

host, port, email = sys.argv[1].strip(), sys.argv[2].strip(), sys.argv[3].strip()
use_ssl = (port == "465")
path = Path("deployment/service.cloud.env.local")
overrides = {
    "DP_DEPLOYMENT": "public",
    "DP_REGISTRATION_MODE": "open",
    "DP_REQUIRE_VERIFICATION": "true",
    "DP_SMTP_HOST": host,
    "DP_SMTP_PORT": port,
    "DP_SMTP_SSL": "true" if use_ssl else "false",
    "DP_SMTP_STARTTLS": "false" if use_ssl else "true",
    "DP_MAIL_FROM": email,
    "DP_SMTP_USERNAME": email,
    "DP_SMTP_PASSWORD_FILE": "/run/secrets/smtp_password",
}
lines = path.read_text(encoding="utf-8").splitlines()
seen = set()
out = []
for line in lines:
    stripped = line.lstrip()
    if "=" in line and not stripped.startswith("#"):
        k = line.split("=", 1)[0].strip()
        if k in overrides:
            out.append(f"{k}={overrides[k]}")
            seen.add(k)
            continue
    out.append(line)
for k, v in overrides.items():
    if k not in seen:
        out.append(f"{k}={v}")
path.write_text("\n".join(out) + "\n", encoding="utf-8")
PY

  COMPOSE_ARGS=(
    docker compose
    --env-file deployment/compose.cloud.env.local
    -f deployment/compose.yml
    -f deployment/compose.smtp.yml
    -f deployment/compose.cloud-4g.yml
  )
  "${COMPOSE_ARGS[@]}" up -d --force-recreate api worker vision-worker mail-worker beat
  echo "已开启公网邮箱验证码自助注册（发件邮箱：${SMTP_EMAIL}，SMTP：${SMTP_HOST}:${SMTP_PORT}）。"
  exit 0
fi

if [[ "${1:-}" == "create-user" ]]; then
  shift
  USERNAME="${1:?Usage: create-user <username> <email> <display_name> [--admin]}"
  EMAIL="${2:?Usage: create-user <username> <email> <display_name> [--admin]}"
  DISPLAY_NAME="${3:?Usage: create-user <username> <email> <display_name> [--admin]}"
  IS_ADMIN="false"
  if [[ "${4:-}" == "--admin" ]]; then
    IS_ADMIN="true"
  fi
  "${COMPOSE_ARGS[@]}" exec -it api python -c "
import getpass, sys
from app.auth import add_user
from app.config import Settings
from app.db import Database
from app.schemas import Register

settings = Settings()
pw = getpass.getpass('请输入密码（8-64位，包含大小写字母/数字/符号中至少3类）: ')
pw2 = getpass.getpass('请再次确认密码: ')
if pw != pw2:
    print('两次输入的密码不一致'); sys.exit(1)
database = Database(settings.database_url, settings)
try:
    with database.Session() as db:
        user = add_user(
            db,
            Register(username=sys.argv[1], email=sys.argv[2], name=sys.argv[3], password=pw),
            settings,
            verified=True,
            admin=(sys.argv[4] == 'true'),
        )
        db.commit()
        print(f'账号创建成功: username={user.username}, admin={user.platform_admin}')
finally:
    database.engine.dispose()
" "$USERNAME" "$EMAIL" "$DISPLAY_NAME" "$IS_ADMIN"
  exit 0
fi

DOMAIN="${1:-}"
if [[ -z "$DOMAIN" ]]; then
  echo "用法: sudo bash scripts/deploy-cloud-4g.sh <你的域名，例如 mydataset.top>"
  exit 1
fi

if ! command -v docker >/dev/null 2>&1; then
  echo "未检测到 docker，请先安装 Docker。"
  exit 1
fi
if ! docker compose version >/dev/null 2>&1; then
  echo "未检测到 docker compose 插件，请先安装 docker-compose-plugin。"
  exit 1
fi

echo "==> [1/5] 检查并配置 4 GB Swap（保护 4 GiB 内存不 OOM）"
SWAP_MB="$(free -m | awk '/^Swap:/ {print $2}')"
if [[ "${SWAP_MB:-0}" -lt 2048 ]] && [[ ! -f /swapfile ]]; then
  fallocate -l 4G /swapfile
  chmod 600 /swapfile
  mkswap /swapfile
  swapon /swapfile
  grep -q '^/swapfile ' /etc/fstab || echo '/swapfile none swap sw 0 0' >> /etc/fstab
  echo "    已创建并启用 4 GB Swap。"
else
  echo "    Swap 已就绪（当前 ${SWAP_MB:-0} MB）。"
fi

echo "==> [2/5] 拉取基础依赖镜像并解析精确 Digest"
declare -A BASE_REFS=(
  [MYSQL_IMAGE]="mysql:8.4.11"
  [MINIO_IMAGE]="coollabsio/minio:latest"
  [MC_IMAGE]="bitnamilegacy/minio-client:latest"
  [REDIS_IMAGE]="redis:7"
  [CLAMAV_IMAGE]="clamav/clamav:stable"
)
RESOLVED_ENV=""
for key in MYSQL_IMAGE MINIO_IMAGE MC_IMAGE REDIS_IMAGE CLAMAV_IMAGE; do
  ref="${BASE_REFS[$key]}"
  docker pull "$ref"
  digest="$(docker image inspect "$ref" --format '{{index .RepoDigests 0}}')"
  if [[ -z "$digest" || "$digest" != *"@sha256:"* ]]; then
    echo "无法解析 $ref 的镜像摘要"; exit 1
  fi
  RESOLVED_ENV+="${key}=${digest}"$'\n'
done

echo "==> [3/5] 生成独立密钥（已存在则保留，不会重置旧数据）"
python3 - <<'PY'
import base64, json, os, secrets
from pathlib import Path

sec = Path("deployment/secrets")
sec.mkdir(parents=True, exist_ok=True)
os.chmod(sec, 0o755)

def ensure(name: str, value: str) -> str:
    p = sec / name
    if not p.exists():
        p.write_text(value, encoding="utf-8")
    os.chmod(p, 0o644)
    return p.read_text(encoding="utf-8").strip()

ensure("app_key", secrets.token_hex(32))
ensure("session_signing_key", secrets.token_hex(32))
ensure("mfa_encryption_keys", json.dumps([base64.urlsafe_b64encode(secrets.token_bytes(32)).decode()]))
mysql_pw = ensure("mysql_password", secrets.token_hex(24))
ensure("mysql_root_password", secrets.token_hex(32))
ensure("minio_root_user", "dp_storage_admin")
ensure("minio_root_password", secrets.token_hex(32))
ensure("s3_access_key", "dp_" + secrets.token_hex(10))
ensure("s3_secret_key", secrets.token_hex(32))
redis_pw = ensure("redis_password", secrets.token_hex(24))
ensure("database_url", f"mysql+pymysql://dp_app:{mysql_pw}@mysql:3306/dataset_platform?charset=utf8mb4")
ensure("redis_url", f"redis://:{redis_pw}@redis:6379/0")
print("    12 项密钥文件已就绪。")
PY

echo "==> [4/5] 写入 2核 4G 云端环境配置（https://${DOMAIN}）"
if [[ ! -f deployment/service.cloud.env.local ]]; then
  cp deployment/service.env.example deployment/service.cloud.env.local
fi
python3 - "$DOMAIN" <<'PY'
import sys
from pathlib import Path

domain = sys.argv[1].strip()
path = Path("deployment/service.cloud.env.local")
overrides = {
    "DP_ENVIRONMENT": "production",
    "DP_DEPLOYMENT": "public",
    "DP_REGISTRATION_MODE": "open" if Path("deployment/secrets/smtp_password").exists() else "closed",
    "DP_PUBLIC_URL": f"https://{domain}",
    "DP_FRONTEND_URL": f"https://{domain}",
    "DP_CORS_ORIGINS": f'["https://{domain}"]',
    "DP_COOKIE_SECURE": "true",
    "DP_REQUIRE_ADMIN_MFA": "true",
    "DP_SCAN_MODE": "clamav",
    "DP_DATABASE_POOL_SIZE": "5",
    "DP_DATABASE_MAX_OVERFLOW": "5",
    "DP_DATABASE_ASYNC_POOL_SIZE": "3",
    "DP_API_THREAD_TOKENS": "20",
    "DP_UPLOAD_MAX_INFLIGHT": "4",
    "DP_DOWNLOAD_MAX_INFLIGHT": "4",
    "DP_MEDIA_MAX_INFLIGHT": "2",
    "DP_VISION_ENABLED": "false",
}
lines = path.read_text(encoding="utf-8").splitlines()
seen = set()
out = []
for line in lines:
    if "=" in line and not line.lstrip().startswith("#"):
        k = line.split("=", 1)[0].strip()
        if k in overrides:
            out.append(f"{k}={overrides[k]}")
            seen.add(k)
            continue
    out.append(line)
for k, v in overrides.items():
    if k not in seen:
        out.append(f"{k}={v}")
path.write_text("\n".join(out) + "\n", encoding="utf-8")
PY

cat > deployment/compose.cloud.env.local <<EOF
${RESOLVED_ENV}DP_SERVICE_ENV=./service.cloud.env.local
DP_SITE_ADDRESS=${DOMAIN}
DP_WEB_BIND=0.0.0.0
DP_HTTPS_PORT=443
DP_APP_IMAGE=dataset-platform-api:cloud-4g
DP_WEB_IMAGE=dataset-platform-web:cloud-4g
DP_SCAN_IMAGE=dataset-platform-scanner:cloud-4g
EOF

echo "==> [5/5] 构建并启动全套服务（首次编译前端与拉取 ClamAV 病毒库需几分钟）"
"${COMPOSE_ARGS[@]}" build api web clamav
"${COMPOSE_ARGS[@]}" up -d
"${COMPOSE_ARGS[@]}" ps

echo ""
echo "================================================================"
echo "部署命令执行完成！请等待约 30-90 秒让 Caddy 自动签发 HTTPS 证书。"
echo "访问地址: https://${DOMAIN}"
echo ""
echo "接下来请执行以下 2 条命令创建管理员与面试官体验账号："
echo "  sudo bash scripts/deploy-cloud-4g.sh create-user admin admin@${DOMAIN} 平台管理员 --admin"
echo "  sudo bash scripts/deploy-cloud-4g.sh create-user demo demo@${DOMAIN} 面试体验账号"
echo "================================================================"
