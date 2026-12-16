import {
  BorderStyle,
  Document,
  HeadingLevel,
  Packer,
  Paragraph,
  ShadingType,
  Table,
  TableCell,
  TableRow,
  TextRun,
  WidthType,
} from 'docx';
import type { ExportSnapshot } from './export-data';

const FONT_FAMILY = 'Calibri';
const HEADER_FILL = 'E6F4F1';
const STRIPE_FILL = 'F8FAFC';
const QUOTE_FILL = 'F1F5F9';
const BORDER_COLOR = 'CBD5E1';

function heading1(text: string): Paragraph {
  return new Paragraph({
    heading: HeadingLevel.HEADING_1,
    spacing: { before: 320, after: 140 },
    children: [
      new TextRun({
        text,
        bold: true,
        size: 28,
        font: FONT_FAMILY,
        color: '0F766E',
      }),
    ],
  });
}

function heading2(text: string): Paragraph {
  return new Paragraph({
    heading: HeadingLevel.HEADING_2,
    spacing: { before: 240, after: 100 },
    children: [
      new TextRun({
        text,
        bold: true,
        size: 24,
        font: FONT_FAMILY,
        color: '1F2933',
      }),
    ],
  });
}

function bodyParagraph(
  text: string,
  options: { boldPrefix?: string; italic?: boolean; spacingAfter?: number } = {},
): Paragraph {
  const children: TextRun[] = [];
  if (options.boldPrefix) {
    children.push(
      new TextRun({
        text: options.boldPrefix,
        bold: true,
        size: 22,
        font: FONT_FAMILY,
      }),
    );
  }
  children.push(
    new TextRun({
      text,
      italics: options.italic ?? false,
      size: 22,
      font: FONT_FAMILY,
    }),
  );
  return new Paragraph({
    spacing: { after: options.spacingAfter ?? 120 },
    children,
  });
}

function cell(
  text: string,
  widthPct: number,
  options: { header?: boolean; shade?: string; bold?: boolean } = {},
): TableCell {
  const lines = text.split(/\r?\n/);
  return new TableCell({
    width: { size: widthPct, type: WidthType.PERCENTAGE },
    shading: options.header
      ? { type: ShadingType.CLEAR, fill: HEADER_FILL, color: 'auto' }
      : options.shade
        ? { type: ShadingType.CLEAR, fill: options.shade, color: 'auto' }
        : undefined,
    margins: { top: 90, bottom: 90, left: 120, right: 120 },
    children: lines.map(
      (line) =>
        new Paragraph({
          spacing: { after: 40 },
          children: [
            new TextRun({
              text: line,
              bold: options.header || options.bold || false,
              size: options.header ? 20 : 19,
              font: FONT_FAMILY,
            }),
          ],
        }),
    ),
  });
}

function styledTable(
  headers: readonly string[],
  rows: readonly (readonly string[])[],
  widthsPct: readonly number[],
): Table {
  const tableRows: TableRow[] = [
    new TableRow({
      tableHeader: true,
      cantSplit: true,
      children: headers.map((header, index) =>
        cell(header, widthsPct[index] ?? 20, { header: true }),
      ),
    }),
    ...rows.map(
      (row, rowIndex) =>
        new TableRow({
          cantSplit: true,
          children: row.map((value, colIndex) =>
            cell(value, widthsPct[colIndex] ?? 20, {
              shade: rowIndex % 2 === 1 ? STRIPE_FILL : undefined,
            }),
          ),
        }),
    ),
  ];

  return new Table({
    width: { size: 100, type: WidthType.PERCENTAGE },
    borders: {
      top: { style: BorderStyle.SINGLE, size: 4, color: BORDER_COLOR },
      bottom: { style: BorderStyle.SINGLE, size: 4, color: BORDER_COLOR },
      left: { style: BorderStyle.SINGLE, size: 4, color: BORDER_COLOR },
      right: { style: BorderStyle.SINGLE, size: 4, color: BORDER_COLOR },
      insideHorizontal: {
        style: BorderStyle.SINGLE,
        size: 4,
        color: BORDER_COLOR,
      },
      insideVertical: {
        style: BorderStyle.SINGLE,
        size: 4,
        color: BORDER_COLOR,
      },
    },
    rows: tableRows,
  });
}

function validationSourceLabel(source: string): string {
  if (source === 'ia_aceita') {
    return 'Sugestão da IA aceita';
  }
  if (source === 'ia_editada') {
    return 'Sugestão da IA editada';
  }
  if (source === 'manual_pesquisador') {
    return 'Codificação manual do pesquisador';
  }
  return source;
}

function quarantineOutcomeLabel(outcome: string): string {
  if (outcome === 'ajustada') {
    return 'Ajustada manualmente pelo pesquisador';
  }
  if (outcome === 'descartada') {
    return 'Descartada pelo pesquisador';
  }
  return 'Pendente na Bandeja de Atenção';
}

function categoryHierarchyPath(
  categoryName: string,
  subcategoryName: string,
  codeName: string,
): string {
  if (!categoryName) {
    return `Sem categoria > ${codeName}`;
  }
  if (subcategoryName) {
    return `${categoryName} > ${subcategoryName} > ${codeName}`;
  }
  return `${categoryName} > ${codeName}`;
}

/**
 * Gera o Relatório de Pesquisa `.docx` com as 4 seções fixas na ordem
 * especificada pela Issue #15.
 */
export async function buildResearchReportDocx(
  snapshot: ExportSnapshot,
  appVersion: string,
  exportedAt: string,
): Promise<Buffer> {
  const children: Array<Paragraph | Table> = [
    new Paragraph({
      heading: HeadingLevel.TITLE,
      spacing: { after: 120 },
      children: [
        new TextRun({
          text: `Relatório de Pesquisa — ${snapshot.project.title}`,
          bold: true,
          size: 34,
          font: FONT_FAMILY,
          color: '115E59',
        }),
      ],
    }),
    bodyParagraph(
      `Fotografia do estado da análise exportada em ${exportedAt} pelo aplicativo dIAlogo (versão ${appVersion}).`,
      { italic: true },
    ),
  ];

  if (
    snapshot.readiness.pendingSuggestionsCount > 0 ||
    snapshot.readiness.pendingQuarantineCount > 0
  ) {
    children.push(
      bodyParagraph(
        `Aviso sobre pendências no momento da exportação: ${snapshot.readiness.pendingSuggestionsCount} trecho(s) pendente(s) de decisão e ${snapshot.readiness.pendingQuarantineCount} item(ns) na Bandeja de Atenção. Nenhum item pendente, rejeitado ou retido foi incluído nos resultados ou nas citações.`,
        { boldPrefix: 'Atenção: ' },
      ),
    );
  }

  // Seção 1: Identificação
  children.push(
    heading1('1. Identificação'),
    bodyParagraph(snapshot.project.title, {
      boldPrefix: 'Título da pesquisa: ',
    }),
    bodyParagraph(
      snapshot.project.researchObjective || 'Objetivo não informado.',
      { boldPrefix: 'Objetivo da pesquisa: ' },
    ),
    bodyParagraph(
      snapshot.project.methodologyNotes || 'Sem notas metodológicas.',
      { boldPrefix: 'Notas metodológicas: ' },
    ),
    bodyParagraph(`dIAlogo v${appVersion}`, {
      boldPrefix: 'Versão do aplicativo: ',
    }),
    bodyParagraph(exportedAt, { boldPrefix: 'Data e hora da exportação: ' }),
  );

  if (snapshot.materials.length === 0) {
    children.push(
      bodyParagraph('Nenhum Material de Pesquisa foi importado até o momento.'),
    );
  } else {
    children.push(
      heading2('Materiais de Pesquisa e integridade (SHA-256)'),
      styledTable(
        ['Código', 'Título', 'Caracteres', 'Unidades de Contexto', 'SHA-256'],
        snapshot.materials.map((material) => [
          material.externalCode,
          material.title,
          String(material.charLength),
          String(material.contextUnitCount),
          material.contentSha256,
        ]),
        [14, 26, 12, 14, 34],
      ),
    );
  }

  // Seção 2: Como a análise foi feita
  const { scoreboard } = snapshot;
  children.push(
    heading1('2. Como a análise foi feita'),
    bodyParagraph(
      'Este relatório segue o princípio do Protagonismo do Pesquisador na Análise de Conteúdo (Laurence Bardin). Todas as propostas produzidas por Inteligência Artificial constituem apenas sugestões preliminares, revisadas localmente. Somente Unidades de Registro validadas manualmente pelo pesquisador humano (aceitas, editadas ou codificadas manualmente) entram nos cálculos e nas citações deste relatório.',
      { boldPrefix: 'Protagonismo do Pesquisador: ' },
    ),
  );

  if (snapshot.generationRuns.length === 0) {
    children.push(
      bodyParagraph(
        'Nenhuma geração com IA foi executada até esta exportação (análise conduzida manualmente).',
      ),
    );
  } else {
    children.push(
      heading2('Execuções de extração assistida por IA'),
      styledTable(
        [
          'Material',
          'Provedor / Modelo',
          'Tamanho do lote (1 a 5)',
          'Lotes',
          'Contextos analisados',
          'Sugestões',
          'Em atenção',
        ],
        snapshot.generationRuns.map((run) => [
          run.materialExternalCode,
          `${run.provider} / ${run.model}`,
          String(run.batchSize),
          String(run.batchCount),
          String(run.contextsAnalyzed),
          String(run.suggestionsCount),
          String(run.quarantineCount),
        ]),
        [14, 24, 14, 10, 14, 12, 12],
      ),
    );
  }

  children.push(
    heading2('Total de sugestões e placar de decisões'),
    styledTable(
      ['Indicador', 'Quantidade'],
      [
        ['Total de sugestões geradas pela IA', String(scoreboard.totalSuggestions)],
        ['Sugestões aceitas', String(scoreboard.accepted)],
        ['Sugestões editadas e validadas', String(scoreboard.edited)],
        ['Sugestões rejeitadas', String(scoreboard.rejected)],
        ['Sugestões ainda pendentes de revisão', String(scoreboard.pending)],
        [
          'Codificações manuais validadas pelo pesquisador',
          String(scoreboard.manualValidated),
        ],
        [
          'Itens na Bandeja de Atenção (pendentes)',
          String(scoreboard.quarantinePending),
        ],
        [
          'Itens da Bandeja de Atenção ajustados manualmente',
          String(scoreboard.quarantineAdjusted),
        ],
        [
          'Itens da Bandeja de Atenção descartados',
          String(scoreboard.quarantineDiscarded),
        ],
      ],
      [75, 25],
    ),
  );

  // Seção 3: Resultados
  children.push(heading1('3. Resultados'));
  if (snapshot.frequencyRows.length === 0) {
    children.push(
      bodyParagraph(
        'Nenhum vínculo entre Unidade de Registro validada e Código foi registrado até o momento.',
      ),
    );
  } else {
    const totalCount = snapshot.frequencyRows.reduce(
      (sum, row) => sum + row.count,
      0,
    );
    const roundedPercentageTotal = snapshot.frequencyRows
      .reduce((sum, row) => sum + Number(row.percentage.toFixed(2)), 0)
      .toFixed(2);
    children.push(
      bodyParagraph(
        `Frequências calculadas exclusivamente sobre os ${totalCount} vínculo(s) validado(s) do projeto (sugestões pendentes, rejeitadas e itens em quarentena são omitidos).`,
      ),
      styledTable(
        [
          'Categoria',
          'Subcategoria',
          'Código',
          'Categoria > Subcategoria > Código',
          'Contagem',
          'Porcentagem',
        ],
        [
          ...snapshot.frequencyRows.map((row) => [
            row.categoryName || 'Sem categoria',
            row.subcategoryName || '—',
            row.codeName,
            categoryHierarchyPath(
              row.categoryName,
              row.subcategoryName,
              row.codeName,
            ),
            String(row.count),
            `${row.percentage.toFixed(2)}%`,
          ]),
          [
            'Total',
            '—',
            '—',
            'Todos os vínculos validados',
            String(totalCount),
            `${roundedPercentageTotal}%`,
          ],
        ],
        [18, 16, 18, 28, 10, 10],
      ),
    );
  }

  // Seção 4: Citações agrupadas por categoria
  children.push(heading1('4. Citações agrupadas por categoria'));
  if (snapshot.quoteGroups.length === 0) {
    children.push(
      bodyParagraph(
        'Nenhuma citação validada disponível para exibição nesta fotografia do projeto.',
      ),
    );
  } else {
    for (const group of snapshot.quoteGroups) {
      children.push(heading2(group.categoryName));
      for (const quote of group.quotes) {
        const citationId = `${quote.materialExternalCode} · ${quote.contextUnitDisplayId}`;
        const codeTrail = quote.subcategoryName
          ? `${quote.subcategoryName} > ${quote.codeName}`
          : quote.codeName;
        children.push(
          new Paragraph({
            spacing: { before: 140, after: 60 },
            children: [
              new TextRun({
                text: citationId,
                bold: true,
                size: 22,
                font: FONT_FAMILY,
                color: '0F766E',
              }),
              new TextRun({
                text: `  |  Código: ${codeTrail}  |  ${validationSourceLabel(
                  quote.validationSource,
                )}`,
                size: 20,
                font: FONT_FAMILY,
                color: '475569',
              }),
            ],
          }),
          new Paragraph({
            spacing: { after: 60 },
            shading: { type: ShadingType.CLEAR, fill: QUOTE_FILL, color: 'auto' },
            indent: { left: 240, right: 240 },
            children: [
              new TextRun({
                text: 'Trecho em destaque: ',
                bold: true,
                size: 21,
                font: FONT_FAMILY,
              }),
              new TextRun({
                text: `“${quote.verbatimText}”`,
                bold: true,
                size: 21,
                font: FONT_FAMILY,
              }),
            ],
          }),
          new Paragraph({
            spacing: { after: 140 },
            indent: { left: 240, right: 240 },
            children: [
              new TextRun({
                text: 'Unidade de Contexto completa: ',
                bold: true,
                italics: true,
                size: 20,
                font: FONT_FAMILY,
                color: '475569',
              }),
              new TextRun({
                text: quote.contextUnitExcerpt,
                size: 20,
                font: FONT_FAMILY,
                color: '334155',
              }),
            ],
          }),
        );
      }
    }
  }

  const document = new Document({
    creator: 'dIAlogo',
    title: `Relatório de Pesquisa — ${snapshot.project.title}`,
    description:
      'Relatório científico gerado localmente pelo dIAlogo com protagonismo do pesquisador.',
    sections: [{ children }],
  });
  return Packer.toBuffer(document);
}

/**
 * Gera o Anexo Metodológico de Auditoria `.docx` com a tabela cronológica
 * completa de decisões (incluindo o que mudou em edições) e o registro da
 * Bandeja de Atenção.
 */
export async function buildAuditAnnexDocx(
  snapshot: ExportSnapshot,
  appVersion: string,
  exportedAt: string,
): Promise<Buffer> {
  const children: Array<Paragraph | Table> = [
    new Paragraph({
      heading: HeadingLevel.TITLE,
      spacing: { after: 120 },
      children: [
        new TextRun({
          text: `Anexo Metodológico de Auditoria — ${snapshot.project.title}`,
          bold: true,
          size: 32,
          font: FONT_FAMILY,
          color: '115E59',
        }),
      ],
    }),
    bodyParagraph(
      `Registro completo de decisões e itens em atenção exportado em ${exportedAt} pelo dIAlogo (versão ${appVersion}).`,
      { italic: true },
    ),
    heading1('1. Tabela cronológica de decisões'),
  ];

  if (snapshot.auditDecisions.length === 0) {
    children.push(
      bodyParagraph('Nenhuma decisão foi registrada na trilha de auditoria até o momento.'),
    );
  } else {
    children.push(
      styledTable(
        [
          'Data/Hora',
          'Contexto / Entidade',
          'Proposta da IA / Estado anterior',
          'Justificativa da IA',
          'Decisão',
          'O que mudou / Estado final',
        ],
        snapshot.auditDecisions.map((decision) => [
          decision.createdAt,
          decision.contextLabel,
          decision.proposalSummary,
          decision.justificationText,
          decision.decisionLabel,
          decision.changesSummary,
        ]),
        [14, 14, 22, 18, 12, 20],
      ),
    );
  }

  children.push(heading1('2. Bandeja de Atenção (Quarentena)'));
  if (snapshot.quarantineEntries.length === 0) {
    children.push(
      bodyParagraph(
        'Nenhum item foi retido na Bandeja de Atenção até o momento.',
      ),
    );
  } else {
    children.push(
      styledTable(
        [
          'Contexto',
          'Gerado em',
          'Texto proposto pela IA',
          'Motivo da retenção',
          'Unidade de Contexto original',
          'Desfecho',
        ],
        snapshot.quarantineEntries.map((entry) => [
          `${entry.materialExternalCode} · ${entry.displayId}`,
          entry.generatedAt,
          entry.proposedText,
          `${entry.reasonLabel} (${entry.reason})`,
          entry.originalText,
          entry.resolvedAt
            ? `${quarantineOutcomeLabel(entry.outcome)} em ${entry.resolvedAt}`
            : quarantineOutcomeLabel(entry.outcome),
        ]),
        [13, 13, 21, 17, 21, 15],
      ),
    );
  }

  const document = new Document({
    creator: 'dIAlogo',
    title: `Anexo Metodológico de Auditoria — ${snapshot.project.title}`,
    description:
      'Anexo metodológico com trilha cronológica de decisões e Bandeja de Atenção do dIAlogo.',
    sections: [{ children }],
  });
  return Packer.toBuffer(document);
}
