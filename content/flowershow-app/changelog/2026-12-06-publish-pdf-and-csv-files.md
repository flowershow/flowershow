---
title: Publish PDF and CSV files as pages
date: 2026-12-06
description: Publish a PDF and get a page with the PDF in a viewer; publish a CSV or TSV and get a sortable, filterable table. Both keep a Download button and stay at their own URL.
authors:
  - rufuspollock
showToc: false
image: "[[assets/changelog-publish-pdf-files.webp]]"
---

You can now publish PDFs and spreadsheet exports as pages. Publish `report.pdf` or `cities.csv` the way you publish any other file (CLI, dashboard, drag and drop, GitHub sync or AI tools) and it gets a page at `/report` or `/cities`, with your site's navbar and sidebar, a title, the file's size and a **Download** button. Nothing is converted, and `/report.pdf` and `/cities.csv` still serve the files.

- **PDFs** show in a viewer that fits the screen, phones included, with selectable text. The text inside goes into site search and the page description, and the PDF's own title is used when it has one; scanned PDFs are found by their title.
- **CSV and TSV files** show as a table you can sort by clicking a column header and filter per column. The column names go into the page description and search. Big files show the rows from their first 5 MB.

These pages show up in the sidebar and sitemap. If a Markdown or Word page, or a folder, has the same address, that wins and the file stays a download. Existing links to `report.pdf` keep pointing at the file, and files already on your site become pages when you publish them again.

See [[publish-pdf-files|Publish PDF files as pages]] and [[publish-csv-files|Publish CSV and TSV files as pages]].

![A CSV page: the title "Cities", a Download button and a table sorted by population](/assets/changelog-publish-csv-files.webp)

**Fixes**

- PDF embeds (`![[report.pdf]]`) now fit the width of the page on phones, load pages as you scroll, and let you select and copy text.
- Pages with long code lines or URLs no longer scroll sideways on phones: code blocks scroll on their own, and long URLs and inline code wrap.
- Links inside CSV tables can no longer carry extra HTML attributes from the cell text.
