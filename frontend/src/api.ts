/** 【学习标注：前端 API 层】统一拼接 /api/v1、携带 Cookie、处理中文错误翻译、密码/许可共享规则和常用格式化。 */
export type Row = Record<string, any>;
export class ApiError extends Error { constructor(message: string, public status: number, public retryAfter = 1) { super(message); } }

export const PASSWORD_RULE_MSG = '密码需为 8–64 位，且至少包含大写字母、小写字母、数字、特殊字符中的 3 类';
export const validatePassword = (_: any, value?: string) => {
  if (!value) return Promise.resolve();
  if (value.length < 8 || value.length > 64 || /\s/.test(value)) return Promise.reject(new Error(PASSWORD_RULE_MSG));
  const categories = [/[A-Z]/, /[a-z]/, /[0-9]/, /[^A-Za-z0-9\s]/].filter(re => re.test(value)).length;
  return categories >= 3 ? Promise.resolve() : Promise.reject(new Error(PASSWORD_RULE_MSG));
};

export const LICENSE_PRESETS = [
  { value: '内部专用（禁止对外传播）', label: '仅限内部使用（推荐，最稳妥）', desc: '仅限本组织或获批人员使用，禁止外传与商用。' },
  { value: 'CC-BY-NC-4.0', label: '仅限学术研究 / 非商用（CC-BY-NC-4.0）', desc: '允许学习与科研使用，需注明来源，禁止用于商业用途。' },
  { value: 'CC-BY-4.0', label: '署名即可使用 / 允许商用（CC-BY-4.0）', desc: '允许任何用途（含商用）与修改，只需注明数据来源。' },
  { value: 'CC0-1.0', label: '完全开放无限制（CC0-1.0）', desc: '放弃版权限制，任何人可自由使用，无需署名。' },
  { value: 'Apache-2.0', label: 'Apache-2.0（代码 / 语料常用）', desc: '允许商用与二次分发，需保留版权声明与许可文本。' },
  { value: '__custom__', label: '其他 / 自定义授权条款', desc: '请手动填写专有合同、授权范围或特殊使用限制。' },
];

export function errorText(err: unknown, fallback = '操作未完成，请稍后重试'): string {
  const raw = typeof err === 'string' ? err : (err as any)?.message ? String((err as any).message) : '';
  const msg = raw.trim();
  if (!msg) return fallback;
  if (/[\u4e00-\u9fff]/.test(msg)) return msg;
  const lower = msg.toLowerCase();
  if (lower.includes('webassembly') || lower.includes('content security policy') || lower.includes('wasm-unsafe-eval')) {
    return '浏览器安全策略拦截了本地文件校验组件，请按 Ctrl+F5 强制刷新页面后重试';
  }
  if (lower.includes('failed to fetch') || lower.includes('networkerror') || lower.includes('load failed') || lower.includes('network')) {
    return '网络连接失败，请检查服务是否正常运行或稍后重试';
  }
  if (lower.includes('abort')) return '请求已取消，请重试';
  if (lower.includes('timeout') || lower.includes('timed out')) return '请求超时，请稍后重试';
  if (lower.includes('quotaexceeded')) return '浏览器本地缓存空间不足，请清理后重试';
  if (lower.includes('unexpected token') || lower.includes('json')) return '服务器返回的数据格式异常，请稍后重试';
  if (lower.includes('unauthorized') || lower.includes('401')) return '登录状态已失效，请重新登录';
  if (lower.includes('forbidden') || lower.includes('403')) return '当前账号没有此操作权限';
  if (lower.includes('not found') || lower.includes('404')) return '请求的资源不存在或已被移除';
  if (lower.includes('too large') || lower.includes('413')) return '上传内容超过平台大小限制';
  return fallback;
}

export function retryAfterSeconds(value: string | null): number {
  const seconds = Number(value);
  if (value && Number.isFinite(seconds) && seconds >= 0) return Math.max(1, Math.ceil(seconds));
  const until = value ? Date.parse(value) : NaN;
  return Number.isFinite(until) ? Math.max(1, Math.ceil((until - Date.now()) / 1000)) : 1;
}
export async function api<T = any>(path: string, init: RequestInit = {}): Promise<T> {
  // 所有页面都从这里访问后端；写请求额外携带 X-Requested-With，供服务端做 CSRF 校验。
  let response: Response;
  try {
    response = await fetch('/api/v1' + path, { ...init, credentials: 'include', headers: {
      'Content-Type': 'application/json', 'X-Requested-With': 'dataset-platform', ...init.headers
    }});
  } catch (err) {
    throw new ApiError(errorText(err, '网络连接失败，请检查服务状态后重试'), 0);
  }
  if (!response.ok) {
    const data = await response.json().catch(() => ({}));
    const statusFallback = response.status === 401 ? '请先登录后再操作' : response.status === 403 ? '当前账号没有此操作权限' : response.status === 404 ? '请求的资源不存在' : response.status === 413 ? '上传文件或请求体积超出限制' : response.status === 429 ? '操作过于频繁，请稍后再试' : '请求未完成，请稍后重试';
    throw new ApiError(errorText(data.message, statusFallback), response.status,
      retryAfterSeconds(response.headers.get('Retry-After')));
  }
  return response.json();
}
export const post = (path: string, data: any = {}) => api(path, { method: 'POST', body: JSON.stringify(data) });
export const put = (path: string, data: any) => api(path, { method: 'PUT', body: JSON.stringify(data) });
export const remove = (path: string) => api(path, { method: 'DELETE' });
export const key = () => crypto.randomUUID();
export const bytes = (n: number = 0): string => n >= 1024**3 ? `${(n / 1024**3).toFixed(1)} GB` : n >= 1024**2 ? `${(n / 1024**2).toFixed(1)} MB` : n >= 1024 ? `${(n / 1024).toFixed(1)} KB` : `${n} B`;
export const date = (v?: string) => v ? new Date(v.endsWith('Z') ? v : v + 'Z').toLocaleString('zh-CN') : '—';
export const labels: Record<string, string> = { draft: '草稿', pending_review: '待发布审核', published: '已发布', rejected: '已退回', pending: '待处理', approved: '已通过', clean: '检查通过', quarantine: '检查中', queued: '排队中', running: '运行中', completed: '已完成', failed: '失败', cancelled: '已取消', active: '正常', unlisted: '已下架', blocked: '已封禁', uploading: '上传中', open: '开放下载', application: '申请获取', public: '公开', organization: '组织内', selected: '指定成员', private: '仅自己', text: '文本', image: '图像', audio: '音频', video: '视频', tabular: '表格', multimodal: '多模态', admin: '管理员', reviewer: '审核人', evaluator:'独立测评员', contributor: '贡献者', member: '成员', scan: '文件检查', quality: '质量检查', convert: '格式转换', package: '数据打包', vision: '人物识别', dedup: '重复检测', evaluate: '真值评测', split: '分组划分', curate: '生成去重版本', vision_plan:'自动视觉计划', redacted:'内容已清除', withdrawn:'已撤回', release: '正式训练交付', raw:'原始数据', curated:'已治理交付', certified:'高质量认证' };
