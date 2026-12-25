import React from 'react';
import type { DisplayKind } from '../core/types.js';

interface HelpInfo {
  code: string;
  label: string;
  tone: string;
  summary: string;
  triggers: string[];
  style: string;
  example: string;
  tip?: string;
}

export const KIND_HELP: Record<DisplayKind, HelpInfo> = {
  added: {
    code: 'A',
    label: '新增',
    tone: 'added',
    summary: '监视根目录里出现了一个此前不存在的文件。',
    triggers: [
      '新建文件并完成落盘（通过稳定窗口，默认 100ms 不再变化）',
      '文件从监视范围外被复制 / 移动进来',
      '若该文件属于一次重命名，但配对失败（旧路径未被捕获或内容无法对应），也会记为新增'
    ],
    style: '行底色浅绿，文件左侧显示绿色 A 徽标，右侧状态文字为「新增」',
    example: 'src/app/orders/NEW_ROUTE.ts 被创建 → A 新增',
    tip: '新增文件会一直保留在列表中，直到你切换目录或刷新页面。'
  },
  modified: {
    code: 'M',
    label: '修改中',
    tone: 'modified',
    summary: '已存在的文件内容被改写，且写入已稳定。',
    triggers: [
      '文件内容发生变化并停止写入',
      '同一文件从「新增」再次被修改时，仍保持「新增」状态（避免状态跳变）',
      '写入进行中的短暂阶段会先显示 W 写入中，稳定后回落到 M'
    ],
    style: '行底色浅橙，文件左侧显示橙色 M 徽标，右侧状态文字为「修改中」',
    example: 'src/app/orders/OrderController.ts 被保存 → M 修改中',
    tip: '「修改中」是当前状态标签，并不代表文件此刻仍在被写入；正在写入请看 W。'
  },
  writing: {
    code: 'W',
    label: '写入中',
    tone: 'writing',
    summary: '文件正在被写入，是叠加在 A/M 之上的临时活跃态。',
    triggers: [
      '文件系统报告 change 事件后立即进入写入中',
      '最后一次事件后默认保持 3 秒（activeTtlMs），超时自动回落到真实状态'
    ],
    style: '行底色浅蓝并在左侧加蓝色竖条，文件名为蓝色，页面背景同步变化',
    example: 'Agent 正在写 src/domain/order/order.service.ts → W 写入中',
    tip: '写入中优先级最高：聚合到目录 / 架构层时，只要含 W 的项目就显示写入中。'
  },
  deleted: {
    code: 'D',
    label: '删除',
    tone: 'deleted',
    summary: '此前存在的文件已从目录中移除。',
    triggers: [
      '监听到 unlink 事件',
      '若与同批次的 add 成功配对为重命名，则不会记为删除',
      '可选：启动时 git status 中已删除但未提交的文件也会出现在基线中'
    ],
    style: '行底色浅红，文件名中间贯穿一条删除线，颜色变灰，文件左侧显示红色 D 徽标',
    example: 'src/app/orders/TO_DELETE.ts 被移除 → D 删除（带删除线）',
    tip: '删除状态会保留在列表中，方便回看本轮改动。'
  },
  renamed: {
    code: 'R',
    label: '重命名',
    tone: 'renamed',
    summary: '同一个文件被移动或改名，旧路径消失、新路径出现。',
    triggers: [
      '一次删除与一次新增在稳定窗口内配对成功',
      '优先按文件 inode 匹配，无法取到 inode 时按文件内容哈希前 16 位匹配',
      '配对成功后旧路径从列表中移除，只在新路径上保留一条记录'
    ],
    style: '行底色浅紫，文件左侧显示紫色 R 徽标，时间线中展示为「旧路径 → 新路径」',
    example: 'src/infra/db/cache.tmp.ts → src/infra/db/cache.ts → R 重命名',
    tip: '跨目录移动也属于重命名；内容同时被改写时可能退化为 D + A。'
  }
};

interface Props {
  kind: DisplayKind;
  count?: number;
  onClose: () => void;
  onSwitch?: (kind: DisplayKind) => void;
}

const ORDER: DisplayKind[] = ['added', 'modified', 'writing', 'deleted', 'renamed'];

export default function KindHelp({ kind, count, onClose, onSwitch }: Props) {
  const info = KIND_HELP[kind];
  return (
    <div className="modal-mask" onClick={(e) => e.target === e.currentTarget && onClose()}>
      <div className="modal modal-sm help-modal">
        <div className="modal-head">
          <div>
            <div className="modal-title">
              <span className={`badge ${info.tone}`}>{info.code}</span>
              <span style={{ marginLeft: 8 }}>{info.label} · 状态名词解释</span>
            </div>
            <div className="sub">状态码 {info.code} 表示「{info.label}」，下方说明它在什么情况下出现、如何显示。</div>
          </div>
          <button className="btn" onClick={onClose}>关闭</button>
        </div>
        <div className="help-body">
          <div className="help-tabs">
            {ORDER.map((k) => (
              <button
                key={k}
                className={`btn ${k === kind ? 'on' : ''}`}
                onClick={() => onSwitch && onSwitch(k)}
              >
                {KIND_HELP[k].code} {KIND_HELP[k].label}
              </button>
            ))}
          </div>
          <div className={`help-summary ${info.tone}`}>{info.summary}</div>
          <div className="help-section">
            <div className="help-label">触发条件</div>
            <ul>
              {info.triggers.map((t, i) => <li key={i}>{t}</li>)}
            </ul>
          </div>
          <div className="help-section">
            <div className="help-label">显示样式</div>
            <div className="help-row">
              <span className={`help-demo badge ${info.tone}`}>{info.code}</span>
              <span className="sub">{info.style}</span>
            </div>
          </div>
          <div className="help-section">
            <div className="help-label">示例</div>
            <div className="help-code">{info.example}</div>
          </div>
          {info.tip && (
            <div className="help-section">
              <div className="help-label">补充</div>
              <div className="sub">{info.tip}</div>
            </div>
          )}
          {count !== undefined && (
            <div className="help-foot">
              <span className="sub">当前监视范围内共有</span>
              <span className={`badge ${info.tone}`} style={{ marginLeft: 6 }}>{count} 个文件处于「{info.label}」状态</span>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
