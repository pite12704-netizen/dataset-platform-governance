/** 【学习标注：版本质量详细报告】展示图像质量画像、标注分布均衡度与异常文件筛选预览。 */
import { useEffect, useMemo, useState } from 'react';
import { Alert, App, Button, Card, Descriptions, Modal, Progress, Select, Space, Spin, Statistic, Table, Tag } from 'antd';
import { DownloadOutlined } from '@ant-design/icons';
import { api, bytes, date, errorText, Row } from './api';

export const FLAG_META: Record<string, { label: string; color: string }> = {
  failed: { label: '校验不通过', color: 'red' },
  duplicate: { label: '精确重复', color: 'purple' },
  low_resolution: { label: '低清 (<128px)', color: 'orange' },
  blurry: { label: '疑似模糊', color: 'volcano' },
  too_dark: { label: '过暗', color: 'gold' },
  too_bright: { label: '过曝', color: 'gold' },
  low_contrast: { label: '纯色/低对比', color: 'magenta' },
  extreme_aspect: { label: '极端长宽比', color: 'geekblue' },
};

export function QualityReportModal({
  versionId,
  open,
  onClose,
  onPreview,
}: {
  versionId: string;
  open: boolean;
  onClose: () => void;
  onPreview: (assetId: string) => void;
}) {
  const { message } = App.useApp();
  const [loading, setLoading] = useState(false);
  const [report, setReport] = useState<Row | null>(null);
  const [error, setError] = useState('');
  const [flagFilter, setFlagFilter] = useState<string>('all');

  useEffect(() => {
    if (!open || !versionId) return;
    let active = true;
    setLoading(true);
    setError('');
    setFlagFilter('all');
    api(`/versions/${versionId}/quality-report`)
      .then(data => { if (active) setReport(data); })
      .catch(e => { if (active) setError(errorText(e)); })
      .finally(() => { if (active) setLoading(false); });
    return () => { active = false; };
  }, [open, versionId]);

  const summary = report?.summary || {};
  const imgProf = summary.image_profile;
  const annProf = summary.annotation_profile;
  const samples: Row[] = summary.flagged_samples || [];
  const filtered = useMemo(
    () => (flagFilter === 'all' ? samples : samples.filter(s => (s.flags || []).includes(flagFilter))),
    [samples, flagFilter],
  );

  const exportJson = () => {
    if (!report) return;
    const blob = new Blob([JSON.stringify(report, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = `quality-report-v${report.version_number || ''}-${report.id.slice(0, 8)}.json`;
    link.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    message.success('质量报告 JSON 已导出');
  };

  return (
    <Modal
      title={report ? `${report.dataset_name} · v${report.version_number} 详细质量报告` : '详细质量报告'}
      open={open}
      onCancel={onClose}
      width={980}
      footer={
        <Space>
          {report && <Button icon={<DownloadOutlined />} onClick={exportJson}>导出 JSON 报告</Button>}
          <Button type="primary" onClick={onClose}>关闭</Button>
        </Space>
      }
      destroyOnClose
    >
      {loading && <div style={{ textAlign: 'center', padding: 40 }}><Spin /></div>}
      {error && <Alert type="error" showIcon message={error} />}
      {!loading && !error && report && (
        <Space direction="vertical" size={16} style={{ width: '100%' }}>
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit,minmax(140px,1fr))', gap: 12 }}>
            <Card size="small"><Statistic title="检查覆盖" value={`${summary.checked ?? 0}/${summary.total ?? 0}`} /></Card>
            <Card size="small"><Statistic title="校验通过" value={summary.passed ?? 0} valueStyle={{ color: '#2e6250' }} /></Card>
            <Card size="small"><Statistic title="不通过文件" value={summary.failed ?? 0} valueStyle={{ color: summary.failed ? '#cf1322' : undefined }} /></Card>
            <Card size="small"><Statistic title="精确重复" value={summary.duplicate_files ?? 0} /></Card>
            <Card size="small"><Statistic title="质量关注样本" value={summary.flagged_total ?? samples.length} /></Card>
          </div>
          <div className="muted" style={{ fontSize: 12 }}>
            生成时间：{date(report.created_at)} · 检查引擎：{summary.method || 'rules-v1'}
            {summary.malware_reused > 0 && ` · 已复用 ${summary.malware_reused} 个文件的上传安全扫描记录加速`}
            {Array.isArray(summary.not_checked) && summary.not_checked.length > 0 && ` · 未覆盖项：${summary.not_checked.join('、')}`}
          </div>

          {imgProf && (
            <Card size="small" title={`图像质量画像（${imgProf.count} 张）`}>
              <Descriptions size="small" column={2} items={[
                { key: 'w', label: '宽度（最小 / 中位 / 最大）', children: `${imgProf.width_min} / ${imgProf.width_median} / ${imgProf.width_max} px` },
                { key: 'h', label: '高度（最小 / 中位 / 最大）', children: `${imgProf.height_min} / ${imgProf.height_median} / ${imgProf.height_max} px` },
                { key: 'fmt', label: '格式分布', children: Object.entries(imgProf.formats || {}).map(([k, v]) => `${k}: ${v}`).join(' · ') || '—' },
                { key: 'mode', label: '色彩模式 / EXIF 旋转', children: `${Object.entries(imgProf.modes || {}).map(([k, v]) => `${k}: ${v}`).join(' · ')}${imgProf.exif_rotated ? ` · EXIF 旋转 ${imgProf.exif_rotated} 张` : ''}` },
                { key: 'sharp', label: '平均清晰度（边缘能量）', children: imgProf.avg_sharpness ?? '—' },
                { key: 'luma', label: '平均亮度（0–255）', children: imgProf.avg_luma ?? '—' },
              ]} />
              <div style={{ marginTop: 10 }}>
                <span className="muted" style={{ fontSize: 12, marginRight: 8 }}>点击预警标签筛选下方文件：</span>
                <Space wrap size={6}>
                  {Object.entries(imgProf.warnings || {}).map(([key, count]) => {
                    const meta = FLAG_META[key] || { label: key, color: 'default' };
                    const active = flagFilter === key;
                    return (
                      <Tag
                        key={key}
                        color={Number(count) > 0 ? meta.color : 'default'}
                        style={{ cursor: Number(count) > 0 ? 'pointer' : 'default', fontWeight: active ? 600 : undefined, outline: active ? '2px solid #2e6250' : undefined }}
                        onClick={() => Number(count) > 0 && setFlagFilter(active ? 'all' : key)}
                      >
                        {meta.label}：{String(count)}
                      </Tag>
                    );
                  })}
                </Space>
              </div>
            </Card>
          )}

          {annProf && (
            <Card size="small" title="标注与属性分布画像">
              {annProf.total_review_images > 0 && (
                <div style={{ marginBottom: 12 }}>
                  <Space wrap style={{ marginBottom: 6 }}>
                    <Tag color="green">已终审 {annProf.approved_images}</Tag>
                    <Tag color="blue">待终审 {annProf.submitted_images}</Tag>
                    <Tag>待核对 {annProf.pending_images}</Tag>
                    <Tag>无目标 {annProf.no_target_images}</Tag>
                    <Tag color="purple">重复排除 {annProf.dedup_excluded_images}</Tag>
                    <Tag>已确认目标数 {annProf.approved_objects}</Tag>
                    {annProf.dedup_status !== 'none' && <Tag color={annProf.dedup_status === 'approved' ? 'green' : 'gold'}>去重报告：{annProf.dedup_status === 'approved' ? '已确认' : '待确认'}（{annProf.dedup_pairs} 对）</Tag>}
                  </Space>
                  <Progress percent={Math.round((annProf.approved_images || 0) * 100 / Math.max(1, annProf.total_review_images))} size="small" />
                </div>
              )}
              {Object.keys(annProf.category_counts || {}).length > 0 && (
                <div style={{ marginBottom: 10 }}>
                  <strong style={{ marginRight: 8 }}>类别分布：</strong>
                  <Space wrap>{Object.entries(annProf.category_counts).map(([k, v]) => <Tag key={k} color="geekblue">{k}：{String(v)}</Tag>)}</Space>
                </div>
              )}
              {Object.entries(annProf.attribute_counts || {}).map(([attr, dist]: [string, any]) => {
                const sum = Object.values(dist as Record<string, number>).reduce((a, b) => a + b, 0) || 1;
                return (
                  <div key={attr} style={{ marginBottom: 8 }}>
                    <div style={{ fontSize: 13, fontWeight: 500, marginBottom: 4 }}>{attr}</div>
                    <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit,minmax(190px,1fr))', gap: '4px 16px' }}>
                      {Object.entries(dist as Record<string, number>).map(([val, cnt]) => (
                        <div key={val} style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 12 }}>
                          <span style={{ minWidth: 84, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{val}</span>
                          <Progress percent={Math.round(cnt * 100 / sum)} size="small" style={{ flex: 1, margin: 0 }} format={() => `${cnt}`} />
                        </div>
                      ))}
                    </div>
                  </div>
                );
              })}
            </Card>
          )}

          <Card
            size="small"
            title={`异常与关注文件（显示 ${filtered.length} / 总计 ${summary.flagged_total ?? samples.length}${summary.flagged_truncated ? '，仅保留前 100 条' : ''}）`}
            extra={
              <Select
                size="small"
                style={{ width: 160 }}
                value={flagFilter}
                onChange={setFlagFilter}
                options={[
                  { value: 'all', label: '全部问题类型' },
                  ...Object.entries(FLAG_META).map(([value, meta]) => ({ value, label: meta.label })),
                ]}
              />
            }
          >
            <Table
              rowKey="asset_id"
              size="small"
              dataSource={filtered}
              pagination={{ pageSize: 8, showSizeChanger: false }}
              locale={{ emptyText: '当前筛选下没有异常或告警文件' }}
              columns={[
                { title: '文件名', dataIndex: 'filename', ellipsis: true },
                { title: '尺寸', width: 105, render: (_: unknown, r: Row) => r.dimensions ? `${r.dimensions[0]}×${r.dimensions[1]}` : '—' },
                { title: '大小', dataIndex: 'size', width: 85, render: bytes },
                {
                  title: '问题标签',
                  render: (_: unknown, r: Row) => (
                    <Space wrap size={4}>
                      {(r.flags || []).map((f: string) => {
                        const meta = FLAG_META[f] || { label: f, color: 'default' };
                        return <Tag key={f} color={meta.color}>{meta.label}</Tag>;
                      })}
                    </Space>
                  ),
                },
                { title: '指标 / 原因', ellipsis: true, render: (_: unknown, r: Row) => r.reason || (r.sharpness != null ? `清晰度 ${r.sharpness} · 亮度 ${r.mean_luma}` : '—') },
                {
                  title: '操作',
                  width: 70,
                  render: (_: unknown, r: Row) => r.status === 'clean' ? (
                    <Button type="link" size="small" onClick={() => onPreview(r.asset_id)}>预览</Button>
                  ) : '—',
                },
              ]}
            />
          </Card>
        </Space>
      )}
    </Modal>
  );
}
