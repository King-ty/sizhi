import { useState, type ReactNode } from 'react';
import type { PageName } from '../entry-page.ts';

interface Props { open: (next: PageName, query?: string) => void }

function Installation() {
  const [copied, setCopied] = useState('');
  const [show, setShow] = useState(false);
  const site = new URL('./', document.baseURI).href;
  const commands = [
    '# 预览安装计划，确认后将 --dry-run 换为 --yes',
    './sizhi install --scope user --dry-run',
    '# 需要本机网页、API 和 MCP HTTP 服务时执行',
    './sizhi serve',
    '# 也可在带 Node 的项目目录使用静态站资源',
    `node --experimental-strip-types client/index.mjs selfcheck bundle.json --base-url ${site} --memory`,
  ].join('\n');
  const copy = async () => {
    setShow(true);
    try {
      await navigator.clipboard.writeText(commands);
      setCopied('已复制命令');
    } catch { setCopied('剪贴板不可用，请在下方手动复制。'); }
  };
  return <section className="panel installation" data-testid="install-agent-card">
    <div className="row-between">
      <div>
        <h2>让 Agent 在回答前自证</h2>
        <p>下载本地版，预览 MCP 和 Skill 的安装配置。也可在 Node 项目里调用静态站的模型资源。</p>
      </div>
      <div className="toolbar">
        <a className="btn" data-testid="releases-download-link" href="https://github.com/King-ty/sizhi/releases" target="_blank" rel="noreferrer">下载本地版 ↗</a>
        <button type="button" className="btn" data-testid="copy-install-cmd-btn" onClick={copy}>复制接入命令</button>
      </div>
    </div>
    <details open={show} onToggle={event => setShow(event.currentTarget.open)}>
      <summary>查看接入命令</summary>
      <div role="status" data-testid="copy-install-hint">{copied}</div>
      <pre className="code-viewer mono small" data-testid="install-cmd-text">{commands}</pre>
    </details>
  </section>;
}

export function Introduction({ open }: Props) {
  return <div className="intro">
    <section className="intro-lead">
      <div className="intro-copy">
        <div className="section-kicker">法律论据核验</div>
        <h2>一份法律回答，<br />依据在哪里？</h2>
        <p data-testid="value-prop-3lines">用司直逐字核对引文和卷宗原话，按原版 Lean 模型复算结论，找出需要回到卷宗核实的关键前提。</p>
        <div className="toolbar">
          <button type="button" className="btn btn-primary" data-testid="quick-go-demo" onClick={() => open('selfcheck')}>查看虚构案例演示 →</button>
          <button type="button" className="btn" data-testid="skip-intro" onClick={() => open('home')}>跳过介绍，进入工作台</button>
        </div>
      </div>
      <aside aria-label="虚构案例预览" className="case-preview">
        <div className="row-between"><strong>行政许可办理期限</strong><span className="tag">虚构案例</span></div>
        <p>待核验的初答<br />“已经过了 35 个工作日，仍然没有超期。”</p>
        <dl>
          <dt>卷宗摘录</dt><dd>核定计期已达 35 个工作日</dd>
          <dt>法条依据</dt><dd>《行政许可法》第 42 条</dd>
          <dt>待核实</dt><dd>是否有批准延期的记录？</dd>
        </dl>
        <small>在演示中查看原回答为何被打回，以及修正后的完整报告。</small>
      </aside>
    </section>
    <div className="intro-tools">
      <button type="button" onClick={() => open('library')}>检索法条 <span>查找原文和来源 ↗</span></button>
      <button type="button" data-testid="quick-go-library" onClick={() => open('trial')}>试算模型 <span>填写参数，复核结论 ↗</span></button>
      <button type="button" data-testid="quick-go-builder" onClick={() => open('builder')}>搭建逻辑 <span>连接多项条件 ↗</span></button>
    </div>
    <Installation />
  </div>;
}

export function TaskHome({ open, children }: Props & { children: ReactNode }) {
  const [query, setQuery] = useState('');
  return <div data-testid="task-home" className="task-home">
    <div className="task-heading no-print">
      <h2>工作台</h2>
      <button type="button" className="text-action" onClick={() => open('selfcheck')}>查看虚构案例演示 →</button>
    </div>
    <div className="home-grid">
      {children}
      <aside className="home-sidebar no-print">
        <form className="panel" onSubmit={event => { event.preventDefault(); open('library', query); }}>
          <h2>查法条与试算模型</h2>
          <p className="muted">输入法名、条号、关键词或模型 ID，也可直接打开目录。</p>
          <input type="search" autoComplete="off" spellCheck={false} aria-label="检索法条或模型" data-testid="home-query" placeholder="例如 行政许可法 第42条" value={query} onChange={event => setQuery(event.target.value)} />
          <div className="toolbar">
            <button type="submit" className="btn btn-primary" data-testid="home-search">检索法条</button>
            <button type="button" className="btn" data-testid="home-trial" onClick={() => open('trial', query)}>试算模型</button>
          </div>
        </form>
        <section className="panel">
          <h2>规则与草案</h2>
          <button type="button" className="task-shortcut" onClick={() => open('workbench')}>草案对撞<span>比较草案与模型结论 →</span></button>
          <button type="button" className="task-shortcut" onClick={() => open('builder')}>逻辑搭建<span>连接模型和三值条件 →</span></button>
        </section>
      </aside>
    </div>
  </div>;
}
