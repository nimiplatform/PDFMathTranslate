# PDFMathTranslate

Translate a scientific paper on your PC or from a connected browser and keep its formulas, figures and page layout. The translated PDF contains the translated pages. The bilingual PDF alternates the original and translated pages so you can check the wording against the source.

## Translate your first paper

Use the **Nimi** button at the edge of the window to choose a translation model. Choose a PDF, select its original and target languages, and click **Translate document**. Leave **Pages** blank for the whole paper or enter a range such as `1, 3-5`. Open **Translation settings** to use the embedded text in a digital PDF. Layout detection and precise typesetting need a layout model. For scanned pages, select **Detect layout and scanned text** and configure OCR as well. Word imports require LibreOffice on the processing PC.

The document list shows progress. When a translation finishes, choose **Translated PDF** or **Bilingual PDF** to save a copy. Check technical terminology and formulas against the original before quoting a translation.

## Use a browser

Keep PDFMathTranslate open on the PC that processes your papers. Sign in with the same Nimi account in your browser. In Nimi Home, allow the browser App to import, translate and download documents through PDFMathTranslate on this PC. Use **Refresh list** after granting access. Browser documents are filed separately from documents imported directly on the PC.

## Files and privacy

Imported files and completed PDFs stay in the workspace on the processing PC. On Windows the directory is `%APPDATA%/PDFMathTranslate Workspace/`. On macOS it is `~/Library/Application Support/PDFMathTranslate Workspace/`. The development registration and a local installation have separate workspace references. Export a PDF to keep a copy outside the workspace.

Nimi sends paragraphs to the text model selected for the App. A cloud text route sends those paragraphs to its configured service. Local page analysis uses rendered page images. Font files may be downloaded on first use. A stopped translation requires a fresh user action to run again.

Byaidu and the PDFMathTranslate contributors maintain the upstream project under GNU AGPL v3. [Documentation and support](https://github.com/nimiplatform/PDFMathTranslate)
