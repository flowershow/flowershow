---
title: "Publish Markdown and HTML from the Terminal"
description: "Publish a Markdown or HTML file or folder as a website with one command. Install fl, the Flowershow CLI, and get a live URL in seconds. No account needed to try it."
layout: plain
showToc: false
showEditLink: false
showComments: false
scripts: /js/copy-lines.js
---

<div className="fs-root lp-flow lp-cli">
  <div id="top">
    <section className="hero">
      <div className="wrap hero-grid">
        <div className="hero-copy">
          <span className="uc-badge"><span className="uc-pre">Publish from:</span><span className="uc-name">The terminal</span></span>
          <h1>One command. Live website.</h1>
          <p className="lede">Point <code>fl</code> at a folder of Markdown or HTML and get a URL you can share. No repo, no build, no config.</p>
          <div className="cta-row">
            <a className="btn btn-primary" href="#start">Get started <span className="arw">→</span></a>
            <a className="btn btn-secondary" href="/docs/reference/cli">Read the CLI docs <span className="arw">→</span></a>
          </div>
          <p className="microcopy"><b>Free to start</b> · no account needed to try it · open source</p>
        </div>
        <div className="start" id="start">
          <h2>Live in two lines</h2>
          <ol className="start-list">
            <li>
              <h3>Install</h3>
              <div className="copy-line cmd" data-copy><span className="copy-text">curl -fsSL https://flowershow.app/install.sh | sh</span></div>
              <p>macOS and Linux. May ask for your password.</p>
            </li>
            <li>
              <h3>Publish a folder</h3>
              <div className="copy-line cmd" data-copy><span className="copy-text">fl --anon ./my-folder</span></div>
              <p>You get a live link that lasts 7 days, and a claim link to keep the site.</p>
            </li>
          </ol>
          <p className="start-foot">Have an account? Run <code>fl login</code>, then <code>fl ./my-folder</code>. On Windows, <a href="/docs/reference/cli#installation">download the zip</a>. Using an AI agent? Have it read the <a href="https://raw.githubusercontent.com/flowershow/skills/main/SKILL.md">Flowershow skill</a>.</p>
        </div>
      </div>
    </section>
    <section className="section section-media" id="preview">
      <div className="wrap">
        <div className="hero-media-next">
          <div className="term">
            <div className="term-bar"><span className="hm-dots" aria-hidden="true"><i></i><i></i><i></i></span><span>~/projects</span></div>
            <div className="term-body">
              <div className="ln cmd">fl ./team-offsite</div>
              <div className="ln ok">✓ Uploaded 6 file(s)</div>
              <div className="ln ">Live at <span className="url">team-offsite-maya.flowershow.me</span></div>
              <div className="ln cmd">echo "Dinner is at 8." &gt;&gt; team-offsite/dinner.md</div>
              <div className="ln cmd">fl ./team-offsite</div>
              <div className="ln ok">✓ Updated 1 file(s)</div>
            </div>
          </div>
          <figure className="hm-site">
            <div className="hm-bar">
              <span className="hm-dots" aria-hidden="true"><i></i><i></i><i></i></span>
              <span className="hm-url"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><rect x="3" y="11" width="18" height="11" rx="2" /><path d="M7 11V7a5 5 0 0 1 10 0v4" /></svg><span className="hm-url-text">team-offsite-maya.flowershow.me</span></span>
            </div>
            <img src="/assets/home/team-offsite.webp" alt="A team offsite website published from a folder with the Flowershow CLI" width="1280" height="800" loading="eager" decoding="async" />
          </figure>
        </div>
      </div>
    </section>
    <section className="section proof" id="why">
      <div className="wrap">
        <div className="proof-grid">
          <div className="proof-item">
            <h3>Nothing to set up</h3>
            <p>Publish a Markdown or HTML file, or a folder of them, straight from your computer. No <code>git init</code>, no project, no build step.</p>
          </div>
          <div className="proof-item">
            <h3>Same command, same URL</h3>
            <p>Run <code>fl</code> on the folder again to update the site. Only the files that changed are uploaded.</p>
          </div>
          <div className="proof-item">
            <h3>Easy to automate</h3>
            <p>It is one binary. Call it from a script, a cron job, CI or your <a href="/ai">AI agent</a>.</p>
          </div>
        </div>
      </div>
    </section>
    <section className="section" id="demo">
      <div className="wrap">
        <div className="section-head">
          <span className="eyebrow">Demo</span>
          <h2>See a folder become a site.</h2>
        </div>
        <div className="demo-media">
          <iframe src="https://www.youtube-nocookie.com/embed/E9z0zLewoAM?rel=0" title="Flowershow CLI: a real publish walkthrough" loading="lazy" frameBorder="0" allow="accelerometer; clipboard-write; encrypted-media; gyroscope; picture-in-picture; web-share" referrerPolicy="strict-origin-when-cross-origin" allowFullscreen></iframe>
        </div>
      </div>
    </section>
    <section className="final">
      <div className="wrap">
        <div className="final-card">
          <h2>Files in. Website out.</h2>
          <p>Install <code>fl</code> and publish your first folder.</p>
          <a className="btn btn-primary" href="#start">Get started <span className="arw">→</span></a>
          <p className="fine">Free plan, forever · Open source</p>
        </div>
      </div>
    </section>
  </div>
</div>
