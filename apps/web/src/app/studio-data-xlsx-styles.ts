import { type CellStyle, styleMap, styleKey } from "@cosmora/contracts/data-cell-styles";
import type { DataSettings } from "./studio-data-core";

const rgb = (hex: string) => "FF" + hex.slice(1).toUpperCase();
export function makeXlsxStyles(settings: DataSettings, main: string) {
  const fonts = [
    '<font><sz val="11"/><name val="Calibri"/></font>',
    '<font><b/><sz val="11"/><name val="Calibri"/></font>'
  ];
  const fills = [
    '<fill><patternFill patternType="none"/></fill>',
    '<fill><patternFill patternType="gray125"/></fill>'
  ];
  const borders = [
    "<border/>",
    '<border><left style="thin"/><right style="thin"/><top style="thin"/><bottom style="thin"/></border>'
  ];
  const xfs = [
    '<xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/>',
    '<xf numFmtId="0" fontId="1" fillId="0" borderId="0" xfId="0" applyFont="1"/>'
  ];
  const fontIds = new Map(fonts.map((v, i) => [v, i])),
    fillIds = new Map(fills.map((v, i) => [v, i])),
    xfIds = new Map(xfs.map((v, i) => [v, i]));
  const intern = (arr: string[], ids: Map<string, number>, value: string) => {
    const prior = ids.get(value);
    if (prior !== undefined) return prior;
    const id = arr.length;
    arr.push(value);
    ids.set(value, id);
    return id;
  };
  function addStyle(style: CellStyle, header: boolean) {
    const font = intern(
      fonts,
      fontIds,
      "<font>" +
        ((style.bold ?? header) ? "<b/>" : "") +
        (style.italic ? "<i/>" : "") +
        (style.underline ? "<u/>" : "") +
        '<sz val="' +
        (style.size ?? 11) +
        '"/>' +
        (style.foreground ? '<color rgb="' + rgb(style.foreground) + '"/>' : "") +
        '<name val="' +
        (style.font ?? "Calibri") +
        '"/></font>'
    );
    const fill = style.background
      ? intern(
          fills,
          fillIds,
          '<fill><patternFill patternType="solid"><fgColor rgb="' +
            rgb(style.background) +
            '"/><bgColor indexed="64"/></patternFill></fill>'
        )
      : 0;
    const fmt =
      style.numberFormat === "integer"
        ? 1
        : style.numberFormat === "decimal"
          ? 2
          : style.numberFormat === "percent"
            ? 10
            : style.numberFormat === "rub"
              ? 164
              : 0;
    const alignment =
      style.alignment || style.wrap
        ? "<alignment" +
          (style.alignment ? ' horizontal="' + style.alignment + '"' : "") +
          (style.wrap ? ' wrapText="1"' : "") +
          "/>"
        : "";
    return intern(
      xfs,
      xfIds,
      '<xf numFmtId="' +
        fmt +
        '" fontId="' +
        font +
        '" fillId="' +
        fill +
        '" borderId="' +
        (style.border ? 1 : 0) +
        '" xfId="0" applyFont="1" applyFill="1" applyBorder="1" applyNumberFormat="1"' +
        (alignment ? ' applyAlignment="1"' : "") +
        ">" +
        alignment +
        "</xf>"
    );
  }
  function register(sheet: DataSettings) {
    const cells = new Map<string, number>();
    for (const [key, style] of styleMap(sheet))
      cells.set(key, addStyle(style, key.startsWith("-1:")));
    return (row: number, col: number) => cells.get(styleKey(row, col)) ?? (row === -1 ? 1 : 0);
  }
  const id = register(settings);
  return {
    id,
    register,
    xml: () =>
      '<styleSheet xmlns="' +
      main +
      '"><numFmts count="1"><numFmt numFmtId="164" formatCode="#,##0.00 &quot;₽&quot;"/></numFmts><fonts count="' +
      fonts.length +
      '">' +
      fonts.join("") +
      '</fonts><fills count="' +
      fills.length +
      '">' +
      fills.join("") +
      '</fills><borders count="' +
      borders.length +
      '">' +
      borders.join("") +
      '</borders><cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs><cellXfs count="' +
      xfs.length +
      '">' +
      xfs.join("") +
      '</cellXfs><cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles></styleSheet>'
  };
}
