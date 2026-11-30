# 高质量图像数据治理平台与受控 Agent 助手

**Image Dataset Governance & Controlled Agent Platform**

[![License: MIT](https://img.shields.io/badge/license-MIT-blue)](LICENSE)
[![CI](https://github.com/pite12704-netizen/dataset-platform-governance/actions/workflows/ci.yml/badge.svg)](https://github.com/pite12704-netizen/dataset-platform-governance/actions/workflows/ci.yml)
![Python 3.12](https://img.shields.io/badge/python-3.12-3776ab)
![Node 22](https://img.shields.io/badge/node-22-339933)

面向图像训练数据生产的全链路治理平台，覆盖：
**固定清单与分片接入 → 隔离区检查与去重 → 视觉预标注 → 人工独立复核 → 质量门禁 → 版本冻结发布 → 申请授权与受控交付**。

技术栈采用 **FastAPI + SQLAlchemy 2.0 + MySQL (`READ COMMITTED`) + Redis/Celery + S3/MinIO + React/TypeScript**，内置 **LangGraph 可恢复人工确认工作流**、**权限感知混合 RAG（BM25 + BGE-M3 + Qdrant + RRF）** 与 **只读 MCP Server**。

> 项目定位为可运行、可验证、可学习的完整工程实现，不代表已通过企业级生产容量或模型准确率认证。

---

## 目录

- [3 分钟零依赖快速上手（推荐）](#3-分钟零依赖快速上手推荐)
- [启动后 5 步体验主链路](#启动后-5-步体验主链路)
- [系统架构与核心能力](#系统架构与核心能力)
- [近期重要更新](#近期重要更新)
- [源码阅读导航](#源码阅读导航)
- [完整生产形态部署（Docker Compose）](#完整生产形态部署docker-compose)
- [本地检查与 CI](#本地检查与-ci)
- [已知边界与许可](#已知边界与许可)

---

## 3 分钟零依赖快速上手（推荐）

本地体验**不需要 Docker、MySQL、Redis、MinIO 或本地大模型**，只需 **Python 3.12** 与 **Node.js 22**。

### 1. 克隆仓库并安装依赖

**Windows (PowerShell)：**

```powershell
git clone https://github.com/pite12704-netizen/dataset-platform-governance.git
cd dataset-platform-governance

python -m venv .venv
.venv\Scripts\python.exe -m pip install --require-hashes -r backend\requirements.lock
npm --prefix frontend ci
npm --prefix frontend run build
```

**Linux / macOS：**

```bash
git clone https://github.com/pite12704-netizen/dataset-platform-governance.git
cd dataset-platform-governance

python3.12 -m venv .venv
.venv/bin/python -m pip install --require-hashes -r backend/requirements.lock
npm --prefix frontend ci
npm --prefix frontend run build
```

### 2. 启动隔离学习沙箱

**普通模式：**

```bash
# Linux / macOS
.venv/bin/python scripts/start_public_sandbox.py

# Windows (PowerShell)
.venv\Scripts\python.exe scripts/start_public_sandbox.py
```

**开启 LangGraph 可恢复人工确认流程（无需模型，推荐体验）：**

```bash
# Linux / macOS
.venv/bin/python scripts/start_public_sandbox.py --langgraph

# Windows (PowerShell)
.venv\Scripts\python.exe scripts/start_public_sandbox.py --langgraph
```

启动后浏览器访问终端打印的地址（默认 **http://127.0.0.1:18080/**）。

> **沙箱隔离说明**：每次启动都会在 `var/sandboxes/` 下分配全新的空 SQLite 库和本地对象目录，不创建默认管理员或固定密码，不读取外部部署配置。学习沙箱用于体验完整功能与 UI，不能直接对外提供生产服务；正式栈请使用 MySQL / S3 / Redis / Celery（见下方部署章节）。

---

## 启动后 5 步体验主链路

1. **注册账号并登录**：首次打开直接注册账号（密码要求 8–64 位且包含大/小写字母、数字、符号中至少三类；本地沙箱关闭邮件验证，无需 SMTP）。
2. **创建数据集与草稿版本**：在个人空间新建数据集（支持图像/文本等模态）和草稿版本，填写来源与许可（预置常用开源许可模板）。
3. **拖拽上传或目录批量接入**：在版本详情页拖拽单文件或整个文件夹上传（8 MiB 分片、SHA-256 校验、支持暂停/续传与资产搜索/删除），等待隔离区 `scan` 检查完成。
4. **体验任务追踪、质量画像与复核**：发起去重或质量检查任务，在页面内实时追踪任务进度、查看质量分布画像与明细报告；对图像版本可体验双屏零滚动协同复核工作台。
5. **体验 LangGraph 人工确认与恢复**（使用 `--langgraph` 启动）：打开“数据工作助手”，选择版本并输入去重或质量检查需求 → 查看执行预览（此时图在人工确认节点暂停，尚未创建任务）→ 刷新页面后从“操作记录”恢复并点击确认 → 观察后台任务执行与结果汇总。

更详细的演练剧本请阅读 [docs/project-tour.md](docs/project-tour.md)。

---

## 系统架构与核心能力

```mermaid
flowchart LR
    UI[React 门户 / 双屏复核工作台] --> API[FastAPI 业务 API]
    Agent[受控助手 / 只读 MCP] --> API
    API --> SQL[(MySQL 元数据 / 状态 / 检查点 / Outbox)]
    API --> S3[(私有 S3 / MinIO 对象存储)]
    API --> Queue[Redis / Celery]
    Queue --> Worker[普通 / 视觉 / 邮件 / 检索 Worker]
    Worker --> SQL
    Worker --> S3
    Worker --> Model[内网 VLM / LLM 服务]
    Worker --> Enc[独立 BGE-M3 / Chinese-CLIP 编码服务]
    Enc --> Qdrant[(Qdrant 向量索引)]
```

- **高可靠数据接入**：网页文件夹拖拽与客户端 MySQL/MinIO 导出、固定清单、8 MiB 分片断点续传、SHA-256 校验、两阶段短事务与 `finalize_token` 栅栏、配额预留与异常补偿清理、隔离区扫描。
- **异步任务可靠性与冷热分离**：MySQL `Job` 持久化意图、`FOR UPDATE SKIP LOCKED` 派发租约、角色隔离多队列（普通/视觉/检索/邮件）、`run_token` 执行栅栏与心跳/检查点恢复、`JobPayload` 压缩冷热分离约束热行 JSON ≤ 8 KiB（消除 MySQL `ROW+FULL` binlog 写放大）。
- **多人协作复核与质量治理**：MySQL `READ COMMITTED` 下统一锁序防死锁、短锁领取 + `claim_token` 租约 + `revision` 乐观锁、标注与复核双人角色隔离、双屏对照去重候选、SHA-256 + dHash/BK-tree 近重复检测、Union-Find Group Split 防数据泄漏、版本血缘与不可覆盖发布快照。
- **权限隔离与受控交付**：组织/项目多租户隔离、目录权限下推 SQL 与固定 3 次批量聚合消除 N+1、版本级 Grant 授权与许可确认、审批防自审、网关流式下载（Range + 重新鉴权）、支持导出 COCO / YOLO / 审核 JSON / VLM JSONL。
- **受控 Agent、LangGraph 与混合 RAG**：
  - **混合检索**：字段加权 BM25 + BGE-M3 文本向量 + Chinese-CLIP 图片相似检索 + Qdrant + RRF 融合；SQLAlchemy 事务 Outbox 异步维护索引并游标对账孤儿点；召回前/返回前/历史重放多阶段复核实时权限与来源指纹。
  - **可恢复编排**：LangGraph `StateGraph`、`interrupt/Command` 与自定义 MySQL `SQLGraphSaver`（封闭 JSON 序列化、租约隔离与幂等键），等待人工确认期间不占用数据库连接。
  - **工具治理与模型网关**：白名单只读工具集、只读 JSON-RPC 2.0 MCP Server（企业 OAuth JWKS 验签）、本地小模型 JSON Schema 单步决策协议及基础 10 + 留出 10 项合成门禁、基于 Redis Lua 的跨 API/Worker 模型并发租约与熔断限流。

---

## 近期重要更新

- **性能与并发加固**：新增复合索引与热列迁移（`a4c8d1e7f902`）、`upload_part` 锁外执行 S3 I/O、`GovernanceReport` 小 ID 排序防 MySQL 1038 溢出、管理端分页检索与前端构建按 vendor 拆包。
- **复核与质量升级**：双屏零滚动复核工作台（支持 `Ctrl+Enter` 快捷操作与审核员一步微调通过）、去重对照参考图预览、图像质量分布画像与有界明细报告。
- **上传与交互体验**：文件夹拖拽与批量暂停/续传状态优化（基于 `asset_id` 零请求跳过已完成项）、页内任务进度追踪与下载、草稿资产搜索与删除、中文检索界面自动索引状态检测。
- **注册与安全策略**：8–64 位三类字符密码策略、6 位邮箱注册验证码（`8f3a9c1e5b20`）、WASM SHA-256 CSP 配置、精简生产依赖锁 `backend/requirements-prod.lock` 与 CI MySQL 并发门禁。

---

## 源码阅读导航

本平台共用身份、版本、任务与审计，按模块可从以下入口快速切入（完整索引见 [CODE_STUDY_GUIDE.md](CODE_STUDY_GUIDE.md)）：

| 关注方向 | 建议阅读文档 | 核心源码入口 |
|---|---|---|
| **架构与跨存储一致性** | [架构与一致性](docs/public/architecture.md) | [uploads.py](backend/app/uploads.py)、[imports.py](backend/app/imports.py)、[storage.py](backend/app/storage.py) |
| **任务可靠性与冷热分离** | [项目演示路线](docs/project-tour.md) | [tasks.py](backend/app/tasks.py)、[dispatching.py](backend/app/dispatching.py)、[job_payloads.py](backend/app/job_payloads.py) |
| **并发复核与质量治理** | [项目演示路线](docs/project-tour.md) | [review_workbench.py](backend/app/review_workbench.py)、[image_completeness.py](backend/app/image_completeness.py)、[governance.py](backend/app/governance.py)、[delivery.py](backend/app/delivery.py) |
| **LangGraph 人工确认与恢复** | [LangGraph 实现指南](docs/langgraph-workflow-learning-guide.md) | [agent_graph.py](backend/app/agent_graph.py)、[agent_graph_store.py](backend/app/agent_graph_store.py)、[assistant.py](backend/app/assistant.py) |
| **工具治理、MCP 与模型网关** | [本地模型 Schema 协议](docs/agent-local-model-protocol.md) | [agent_protocol.py](backend/app/agent_protocol.py)、[agent_runtime.py](backend/app/agent_runtime.py)、[agent.py](backend/app/agent.py)、[model_gateway.py](backend/app/model_gateway.py) |
| **混合 RAG 与事务 Outbox** | [多模态检索指南](docs/retrieval-learning-guide.md) | [bm25.py](backend/app/bm25.py)、[retrieval_service.py](backend/app/retrieval_service.py)、[retrieval_events.py](backend/app/retrieval_events.py)、[retrieval_indexing.py](backend/app/retrieval_indexing.py)、[编码服务](services/retrieval_encoder/server.py) |

---

## 完整生产形态部署（Docker Compose）

如需运行完整的 **MySQL + Redis + MinIO/S3 + Celery Workers + Beat + Caddy HTTPS**（以及可选 Qdrant + BGE-M3/Chinese-CLIP 检索编码服务）：

1. 参考 [config/examples](config/examples) 和 `deployment/service.env.example` 准备本地环境配置与密钥文件（切勿将真实密钥提交到 Git）。
2. 参考 [docs/public/deployment.md](docs/public/deployment.md) 配置验证后的基础镜像与 TLS 证书。
3. 使用 `deployment/compose.yml`（按需叠加 `deployment/compose.retrieval.yml`、`deployment/compose.smtp.yml` 或独立端口覆盖 `deployment/compose.9443.yml`）执行数据库迁移并启动服务。

### 部署模式与自助注册开关（公网 / 私有切换）

无需修改业务代码，在本地或云端服务环境文件（如 `deployment/service.env.local` 或 `deployment/service.cloud.env.local`）中调整 `DP_DEPLOYMENT` 与 `DP_REGISTRATION_MODE` 并重启服务容器即可切换：

| 目标场景 | 关键配置 | 行为说明 |
|---|---|---|
| **企业私有部署（关闭自助注册，默认）** | `DP_DEPLOYMENT=private`<br>`DP_REGISTRATION_MODE=closed`（或 `deployment`） | 隐藏前端注册入口并拒绝 `/api/v1/auth/register`；禁止数据集设为互联网公开（`public`）；管理员通过 `scripts/bootstrap_account.py` 或治理后台「创建本地账号」开通成员（无需 SMTP） |
| **公网只读展示（关闭陌生人注册）** | `DP_DEPLOYMENT=public`<br>`DP_REGISTRATION_MODE=closed` | 首页免登录可浏览公开（`public`）数据集，但关闭自助注册，仅允许管理员预建账号登录 |
| **公网开放自助注册** | `DP_DEPLOYMENT=public`<br>`DP_REGISTRATION_MODE=open`<br>`DP_REQUIRE_VERIFICATION=true` + SMTP 配置 | 开放 6 位邮箱验证码自助注册（公网生产环境强制要求配置真实 SMTP 与 TLS/SSL，见 `deployment/compose.smtp.yml`） |

> 提示：修改环境变量后，需执行 `docker compose ... up -d --force-recreate api worker vision-worker mail-worker beat` 使配置生效。

> RAG 向量检索与图片相似检索需要额外启动 Qdrant 及独立编码服务 `services/retrieval_encoder`；视觉预标注与自主只读工具调用需要配置内网兼容 OpenAI 接口的本地模型服务（如 LM Studio）及匹配的门禁报告，公开克隆默认关闭这些外部依赖。

---

## 本地检查与 CI

```bash
bash scripts/setup-cloud.sh
bash scripts/check-cloud.sh
python scripts/audit_repository.py
python scripts/audit_git_history.py
python scripts/public_release.py check --verify-manifest
```

Windows 可使用 `.venv\Scripts\python.exe` 运行相同的 `pytest`、`ruff`、`alembic` 与 `npm --prefix frontend run ...` 检查。普通检查不连接外部 MySQL/Redis/MinIO/模型服务；需要真实 MySQL 的并发回归由 CI 的 `mysql-concurrency-gate` 或专用隔离脚本执行。

---

## 已知边界与许可

- **视觉与模型边界**：视觉输出仅为候选，必须经过人工独立复核与质量门禁；合成工具门禁仅验证工具契约，不代表真实图片准确率或完整 Prompt Injection 防护。
- **能力范围**：当前为受控单 Agent 只读工具循环 + 固定人工确认工作流，不包含多 Agent 团队协作、任意 SQL/Shell 执行或自动批准发布。
- **容量与高可用**：配置上限为防雪崩保护值，不代表 PB 级规模、高可用集群或自动主备切换承诺；生产上线前须在目标环境独立完成备份恢复、安全扫描与负载验收。
- **许可与参与**：项目自身代码采用 [MIT License](LICENSE)，第三方组件与数据集/模型权重保留各自许可（见 [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md)、[CONTRIBUTING.md](CONTRIBUTING.md)、[SECURITY.md](SECURITY.md)）。仓库不含真实业务数据、账号凭据或模型权重。
- **公开维护规范**：维护者发布更新请遵循 [docs/public/github-publication.md](docs/public/github-publication.md)，确保工作区与历史审计全部通过后再推送。
