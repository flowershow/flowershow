---
title: Publish PDF files as pages
date: 2026-12-06
description: Publish a PDF and get a page with the PDF in a viewer and a Download button; the file itself stays at its own URL.
authors:
  - rufuspollock
showToc: false
image: "[[assets/changelog-publish-pdf-files.webp]]"
---

You can now publish PDFs as pages. Publish `report.pdf` the way you publish any other file (CLI, dashboard, drag and drop, GitHub sync or AI tools) and it gets a page at `/report`: your site's navbar and sidebar, the PDF's title, its page count and size, a **Download** button, and the PDF in a viewer that fits the screen, phones included. Nothing is converted, so the layout is exactly the PDF's, and `/report.pdf` still serves the file.

The text inside the PDF goes into site search and the page description; scanned PDFs are found by their title. PDF pages show up in the sidebar and sitemap. If a Markdown or Word page, or a folder, has the same address, that wins and the PDF stays a download. Existing links to `report.pdf` keep pointing at the file, and PDFs already on your site become pages when you publish them again.

See [[publish-pdf-files|Publish PDF files as pages]] for how to link to the page and what is included.

**Fixes**

- PDF embeds (`![[report.pdf]]`) now fit the width of the page on phones, load pages as you scroll, and let you select and copy text.
