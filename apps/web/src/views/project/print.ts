/**
 * Printing a client report on its own ("Print or save as PDF"). A copy of the report marked
 * `data-printable` is put in a container of its own at the end of <body>; while the print dialog
 * is open the print stylesheet (web.css) shows only that container, in dark ink on white. The copy
 * is static markup of what is already on screen; it is removed after printing.
 */

export function printReport(): void {
  const source = document.querySelector<HTMLElement>('.web-report-doc[data-printable]');
  if (!source) return;
  const root = document.documentElement;
  const container = document.createElement('div');
  container.className = 'web-print-root';
  container.appendChild(source.cloneNode(true));
  document.body.appendChild(container);
  root.dataset.print = 'report';
  const done = () => {
    delete root.dataset.print;
    container.remove();
    window.removeEventListener('afterprint', done);
  };
  window.addEventListener('afterprint', done);
  window.print();
}
