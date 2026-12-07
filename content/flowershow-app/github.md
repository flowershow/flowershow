---
title: "Publish a Website from a GitHub Repo"
description: "Connect a GitHub repository and every push updates your website. Publish Markdown docs, a blog, a wiki or a whole site from your repo, with no build pipeline to maintain."
layout: plain
showToc: false
showEditLink: false
showComments: false
scripts: /js/copy-lines.js
---

<div className="fs-root lp-flow lp-github">
  <div id="top">
    <section className="hero">
      <div className="wrap hero-grid">
        <div className="hero-copy">
          <span className="uc-badge"><span className="uc-pre">Publish from:</span><span className="uc-name">GitHub</span></span>
          <h1>Push to publish.</h1>
          <p className="lede">Connect a repo once. Every push updates your website, with no Actions workflow to write and no build to look after.</p>
          <div className="cta-row">
            <a className="btn btn-primary" href="https://cloud.flowershow.app/login">Connect a repo <span className="arw">→</span></a>
            <a className="btn btn-secondary" href="/docs/getting-started/from-github">Read the setup guide <span className="arw">→</span></a>
          </div>
          <p className="microcopy"><b>Free to start</b> · public or private repos · open source</p>
        </div>
        <div className="start" id="start">
          <h2>Connected in three steps</h2>
          <ol className="start-list">
            <li>
              <h3>Create a site</h3>
              <p>Sign in with GitHub and click <b>New Site</b>.</p>
            </li>
            <li>
              <h3>Choose your repo</h3>
              <p>Pick <b>Sync with GitHub</b>, then a repository and branch. Only want <code>/docs</code>? Set it as the root directory.</p>
            </li>
            <li>
              <h3>Push</h3>
              <div className="copy-line cmd" data-copy><span className="copy-text">git push</span></div>
            </li>
          </ol>
          <p className="start-foot">No repo yet? <a href="https://github.com/new?template_owner=flowershow&amp;template_name=flowershow-cloud-template">Start from the template</a>.</p>
        </div>
      </div>
    </section>
    <section className="section section-media" id="preview">
      <div className="wrap">
        <div className="hero-media-next">
          <div className="term">
            <div className="term-bar"><span className="hm-dots" aria-hidden="true"><i></i><i></i><i></i></span><span>~/flowershow</span></div>
            <div className="term-body">
              <div className="ln cmd">git checkout main &amp;&amp; git merge new-guide</div>
              <div className="ln ">1 file changed, 42 insertions(+)</div>
              <div className="ln cmd">git push</div>
              <div className="ln ">To github.com:flowershow/flowershow.git</div>
              <div className="ln ">   main -&gt; main</div>
              <div className="ln ok"># Flowershow syncs your site</div>
            </div>
          </div>
          <figure className="hm-site">
            <div className="hm-bar">
              <span className="hm-dots" aria-hidden="true"><i></i><i></i><i></i></span>
              <span className="hm-url"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><rect x="3" y="11" width="18" height="11" rx="2" /><path d="M7 11V7a5 5 0 0 1 10 0v4" /></svg><span className="hm-url-text">flowershow.app/docs</span></span>
            </div>
            <img src="/assets/uses/websites/rung-docs.webp" alt="The Flowershow docs, published from our own GitHub repository" width="1440" height="900" loading="eager" decoding="async" />
          </figure>
        </div>
      </div>
    </section>
    <section className="section proof" id="why">
      <div className="wrap">
        <div className="proof-grid">
          <div className="proof-item">
            <h3>The repo is the source</h3>
            <p>Your content stays in plain files, with full history. Nothing to copy into a CMS, nothing to drift out of date.</p>
          </div>
          <div className="proof-item">
            <h3>Review before it ships</h3>
            <p>Edit in branches and pull requests. The site changes when the branch you chose changes.</p>
          </div>
          <div className="proof-item">
            <h3>No pipeline to maintain</h3>
            <p>No static site generator to configure, no dependencies to update. Flowershow renders the Markdown for you.</p>
          </div>
        </div>
      </div>
    </section>
    <section className="section section-soft" id="uses">
      <div className="wrap">
        <div className="section-head">
          <span className="eyebrow">What people publish</span>
          <h2>One repo, any kind of site.</h2>
        </div>
        <div className="steps">
          <div className="step">
            <h3>Docs for your project</h3>
            <p>Publish just the <code>/docs</code> folder of a code repo, with a sidebar and table of contents.</p>
            <a className="textlink" href="/uses/docs"><span className="lm-txt">Flowershow for docs</span> <span className="arw">→</span></a>
          </div>
          <div className="step">
            <h3>A team wiki</h3>
            <p>Everyone edits in Git. Wiki-links and backlinks connect the pages.</p>
            <a className="textlink" href="/uses/wikis"><span className="lm-txt">Flowershow for wikis</span> <span className="arw">→</span></a>
          </div>
          <div className="step">
            <h3>Your whole product site</h3>
            <p>Landing page, blog, docs and changelog from one repo. This site is built that way.</p>
            <a className="textlink" href="/uses/product-sites"><span className="lm-txt">Flowershow for product sites</span> <span className="arw">→</span></a>
          </div>
        </div>
      </div>
    </section>
    <section className="final">
      <div className="wrap">
        <div className="final-card">
          <h2>Your repo is already a website.</h2>
          <p>Connect it and see.</p>
          <a className="btn btn-primary" href="https://cloud.flowershow.app/login">Connect a repo <span className="arw">→</span></a>
          <p className="fine">Free plan, forever · Open source</p>
        </div>
      </div>
    </section>
  </div>
</div>
