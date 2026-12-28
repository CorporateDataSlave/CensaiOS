// The made-up one-page menu the Yor PDF checks open, and the wait that proves
// its heading was drawn. Used by the browser check here (yor-pdf.mjs) and by
// the wiki picture (scripts/wiki/stages/yor-pdf.mjs). It lives in this folder
// because scripts/e2e/ ships in the public copy and scripts/wiki/ does not:
// a kept file may not import one that is left out.
import { PDFDocument, StandardFonts, rgb } from 'pdf-lib';

export async function menuPdf() {
  const doc = await PDFDocument.create();
  const page = doc.addPage([612, 792]);
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const bold = await doc.embedFont(StandardFonts.HelveticaBold);
  const ink = rgb(0.12, 0.14, 0.16);
  page.drawText('Spring menu', { x: 72, y: 700, size: 32, font: bold, color: ink });
  page.drawText('Elm Street cafe', { x: 72, y: 668, size: 14, font, color: rgb(0.35, 0.38, 0.42) });
  const lines = [
    'Two eggs, toast, potatoes .......... 9',
    'Buttermilk pancakes ................ 10',
    'Grilled cheese and tomato soup ..... 12',
    'Drip coffee, free refills ........... 3',
  ];
  let y = 610;
  for (const line of lines) {
    page.drawText(line, { x: 72, y, size: 13, font, color: ink });
    y -= 28;
  }
  return Buffer.from(await doc.save());
}

// The menu's heading, "Spring menu" in 32-point bold at (72, 700), as a box on the
// page measured from its top-left corner in points: where its ink has to be.
const HEADING = { left: 72, top: 792 - 700 - 30, right: 290, bottom: 792 - 700 + 8 };

/**
 * Waits until the main page's canvas (not a thumbnail) shows dark ink where the
 * menu's heading is. A canvas and "1 / 1" both appear while the page is still
 * blank, so neither proves pdf.js drew anything.
 */
export async function waitForMenuHeadingInk(page, timeout = 15000, minDarkPixels = 80) {
  const handle = await page.waitForFunction(({ box, min }) => {
    const sheet = document.querySelector('[data-win-frame="true"] canvas[aria-label="Page 1 of 1"]');
    if (!sheet || sheet.width < 10) return false;
    const k = sheet.width / 612;
    const x = Math.floor(box.left * k);
    const y = Math.floor(box.top * k);
    const w = Math.max(1, Math.floor((box.right - box.left) * k));
    const h = Math.max(1, Math.floor((box.bottom - box.top) * k));
    const px = sheet.getContext('2d').getImageData(x, y, w, h).data;
    let dark = 0;
    for (let i = 0; i < px.length; i += 4) {
      if (px[i + 3] > 200 && px[i] + px[i + 1] + px[i + 2] < 240) dark += 1;
    }
    return dark >= min ? dark : false;
  }, { box: HEADING, min: minDarkPixels }, { timeout, polling: 250 });
  return handle.jsonValue();
}
