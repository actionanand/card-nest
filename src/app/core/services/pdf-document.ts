import type { Content, TableCell, TDocumentDefinitions } from 'pdfmake/interfaces';
import type { ExportDocument } from '../models/export';

/** Single source of truth for every name written into exported PDF metadata. */
export const PDF_BRAND_NAME = 'Card Nest';

export const PDF_METADATA = {
  author: PDF_BRAND_NAME,
  creator: PDF_BRAND_NAME,
  producer: PDF_BRAND_NAME,
  subject: `${PDF_BRAND_NAME} financial report`,
  keywords: PDF_BRAND_NAME,
} as const;

const GREEN = '#28684e';
const MUTED = '#587066';
const INK = '#14271e';
const PNG_DATA_URL = /^data:image\/png;base64,[A-Za-z0-9+/=]+$/;
const PAGE_WIDTH = 595.28 - 56;

function table(
  headers: readonly string[],
  rows: ExportDocument['sections'][number]['rows'],
): Content {
  const fontSize = headers.length > 8 ? 6.5 : 7.5;
  const header: TableCell[] = headers.map((text) => ({
    text,
    bold: true,
    color: '#ffffff',
    fillColor: GREEN,
    fontSize,
  }));
  const body: TableCell[][] = rows.length
    ? rows.map((row) =>
        headers.map((_, index) => ({
          text: row.cells[index] ?? '',
          fontSize,
          color:
            row.state === 'warning'
              ? '#a1342e'
              : row.state === 'credit' && index === headers.length - 1
                ? '#197447'
                : INK,
          bold: row.state === 'credit' && index === headers.length - 1,
        })),
      )
    : [
        headers.map((_, index) =>
          index === 0
            ? { text: 'No data in this period.', colSpan: headers.length, color: MUTED, fontSize }
            : { text: '' },
        ),
      ];
  return {
    table: {
      headerRows: 1,
      dontBreakRows: true,
      widths: headers.map(() => '*'),
      body: [header, ...body],
    },
    layout: {
      fillColor: (rowIndex: number) =>
        rowIndex === 0 ? GREEN : rowIndex % 2 === 0 ? '#f5f8f5' : null,
      hLineColor: () => '#dfe7e2',
      vLineWidth: () => 0,
      hLineWidth: () => 0.5,
      paddingLeft: () => 3,
      paddingRight: () => 3,
      paddingTop: () => 3,
      paddingBottom: () => 3,
    },
    margin: [0, 0, 0, 12],
  };
}

export function pdfDocumentDefinition(report: ExportDocument): TDocumentDefinitions {
  const summaryRows: TableCell[][] = [];
  for (let index = 0; index < report.summary.length; index += 2) {
    summaryRows.push(
      [report.summary[index], report.summary[index + 1]].map((item) =>
        item
          ? {
              stack: [
                { text: item.value, bold: true, color: GREEN, fontSize: 11 },
                { text: item.label, color: MUTED, fontSize: 7.5 },
              ],
            }
          : { text: '' },
      ),
    );
  }
  const charts: Content[] = (report.charts ?? [])
    .filter((chart) => !!chart.image && PNG_DATA_URL.test(chart.image))
    .map((chart) => ({
      unbreakable: true,
      margin: [0, 0, 0, 12] as [number, number, number, number],
      stack: [
        {
          text: chart.title,
          bold: true,
          fontSize: 12,
          color: INK,
          margin: [0, 0, 0, 4] as [number, number, number, number],
        },
        { image: chart.image!, width: PAGE_WIDTH },
        { text: `Amounts in ${chart.currency}`, color: MUTED, fontSize: 7 },
      ],
    }));
  const sections: Content[] = report.sections.flatMap((section) => [
    {
      text: section.title,
      bold: true,
      fontSize: 12,
      color: INK,
      margin: [0, 4, 0, 3] as [number, number, number, number],
    },
    ...(section.stats?.length
      ? [
          {
            text: section.stats.map((item) => `${item.label}: ${item.value}`).join('   '),
            color: MUTED,
            fontSize: 7.5,
            margin: [0, 0, 0, 4] as [number, number, number, number],
          },
        ]
      : []),
    table(section.headers, section.rows),
  ]);
  return {
    info: {
      title: report.title,
      author: PDF_METADATA.author,
      creator: PDF_METADATA.creator,
      producer: PDF_METADATA.producer,
      subject: PDF_METADATA.subject,
      keywords: PDF_METADATA.keywords,
    },
    pageSize: 'A4',
    pageMargins: [28, 30, 28, 36],
    defaultStyle: { font: 'Roboto', fontSize: 8, color: INK },
    footer: (page: number, pages: number): Content => ({
      text: `${PDF_BRAND_NAME} · Private, local-first money tracking · Page ${page} of ${pages}`,
      alignment: 'center',
      color: MUTED,
      fontSize: 7,
      margin: [28, 10, 28, 0],
    }),
    content: [
      { text: report.title, bold: true, fontSize: 18, color: INK },
      {
        text: `${report.subtitle} · Generated ${report.generatedOn}`,
        color: MUTED,
        fontSize: 8.5,
        margin: [0, 3, 0, 8],
      },
      {
        canvas: [
          { type: 'line', x1: 0, y1: 0, x2: PAGE_WIDTH, y2: 0, lineWidth: 2, lineColor: GREEN },
        ],
        margin: [0, 0, 0, 8],
      },
      ...(summaryRows.length
        ? [
            {
              table: { widths: ['*', '*'], body: summaryRows },
              layout: 'noBorders',
              margin: [0, 0, 0, 10],
            } as Content,
          ]
        : []),
      ...charts,
      ...sections,
    ],
  };
}

export async function createCardNestPdf(report: ExportDocument) {
  const [pdfModule, fontModule] = await Promise.all([
    import('pdfmake/build/pdfmake'),
    import('pdfmake/build/vfs_fonts'),
  ]);
  const pdfMake = ((pdfModule as { default?: unknown }).default ?? pdfModule) as typeof pdfModule;
  const fonts = ((fontModule as { default?: unknown }).default ?? fontModule) as Parameters<
    typeof pdfModule.addVirtualFileSystem
  >[0];
  pdfMake.addVirtualFileSystem(fonts);
  return pdfMake.createPdf(pdfDocumentDefinition(report));
}
