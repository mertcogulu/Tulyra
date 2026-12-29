import { describe, expect, it } from "vitest";
import { readOds, writeOds } from "../../tools/office/ods";
import { displayValue, evaluate, parseFormula, type EvalContext, type Scalar } from "../../tools/office/sheet/formula";
import { fileFormula, typedFormula } from "../../tools/office/sheet/functions";
import { bookFromSheets, Calculator, odsSheets, xlsSave, xlsxSheets, type EditBook } from "../../tools/office/sheet/model";
import { normal, normalInverse } from "../../tools/office/sheet/numeric";
import { fromOdf, toOdf } from "../../tools/office/sheet/odf-formula";
import { readXls, writeXls } from "../../tools/office/xls";
import { readXlsx, writeXlsx, type Sheet } from "../../tools/office/xlsx";

const cells: Scalar[][] = [
  [1, 10],
  ["text", 20],
  [true, 30],
  [null, 40],
  [5, "x"],
];
const ctx: EvalContext = { sheet: "S", at: { row: 9, col: 9 }, extent: () => ({ rows: 5, cols: 2 }), cell: (_, r, c) => cells[r]?.[c] ?? null };
const calc = (f: string) => displayValue(evaluate(parseFormula(f), ctx));

const D = "{2,3,9,1,8,7,5}";
const E = "{6,5,11,7,5,4,4}";
const FLOWS = "{-10000,2750,4250,3250,2750}";
const DATES = "{39448,39508,39751,39859,39904}";

describe("more functions for loans, statistics and bases", () => {
  // The examples of Excel's own documentation.
  it.each<[string, number, number?]>([
    ["=IPMT(0.1/12,1,36,8000)", -66.67, 2],
    ["=IPMT(0.1,3,3,8000)", -292.45, 2],
    ["=PPMT(0.1/12,1,24,2000)", -75.62, 2],
    ["=PPMT(0.08,10,10,200000)", -27598.05, 2],
    ["=CUMIPMT(0.0075,360,125000,13,24,0)", -11135.23213, 4],
    ["=CUMPRINC(0.0075,360,125000,13,24,0)", -934.1071234, 6],
    ["=CUMPRINC(0.0075,360,125000,1,1,0)", -68.27827118, 6],
    ["=ISPMT(0.1/12,1,36,8000000)", -64814.8148, 3],
    ["=SLN(30000,7500,10)", 2250],
    ["=SYD(30000,7500,10,1)", 4090.91, 2],
    ["=SYD(30000,7500,10,10)", 409.09, 2],
    ["=DB(1000000,100000,6,1,7)", 186083.33, 2],
    ["=DB(1000000,100000,6,2,7)", 259639.42, 2],
    ["=DB(1000000,100000,6,7,7)", 15845.1, 2],
    ["=DDB(2400,300,3650,1)", 1.32, 2],
    ["=DDB(2400,300,10,2,1.5)", 306, 6],
    ["=DDB(2400,300,10,10)", 22.12, 2],
    ["=EFFECT(0.0525,4)", 0.0535427],
    ["=NOMINAL(0.053543,4)", 0.05250032],
    ["=RRI(96,10000,11000)", 0.0009933],
    ["=PDURATION(0.025,2000,2200)", 3.86, 2],
    ["=MIRR({-120000,39000,30000,21000,37000,46000},0.1,0.12)", 0.126094],
    [`=XNPV(0.09,${FLOWS},${DATES})`, 2086.647602, 5],
    [`=XIRR(${FLOWS},${DATES})`, 0.373362535],
    ["=CORREL({3,2,4,5,6},{9,7,12,15,17})", 0.997054486],
    ["=COVAR({3,2,4,5,6},{9,7,12,15,17})", 5.2],
    ["=COVARIANCE.S({2,4,8},{5,11,12})", 9.666666667],
    [`=RSQ(${D},${E})`, 0.05795],
    [`=SLOPE(${D},${E})`, 0.305556],
    [`=STEYX(${D},${E})`, 3.305719],
    ["=INTERCEPT({2,3,9,1,8},{6,5,11,7,5})", 0.0483871],
    ["=FORECAST(30,{6,7,9,15,21},{20,28,31,38,40})", 10.607253],
    [`=SUMX2MY2(${D},${E})`, -55],
    [`=SUMX2PY2(${D},${E})`, 521],
    [`=SUMXMY2(${D},${E})`, 79],
    ["=AVEDEV(4,5,6,7,5,4,3)", 1.020408],
    ["=DEVSQ(4,5,8,7,11,4,3)", 48],
    ["=HARMEAN(4,5,8,7,11,4,3)", 5.028376],
    ["=SKEW(3,4,5,2,3,4,5,6,4,7)", 0.359543071],
    ["=KURT(3,4,5,2,3,4,5,6,4,7)", -0.151799637],
    ["=TRIMMEAN({4,5,6,7,2,3,4,5,1,2,3},0.2)", 3.777777778],
    ["=PERCENTRANK({13,12,11,8,4,3,2,1,1,1},2)", 0.333],
    ["=PERCENTRANK({13,12,11,8,4,3,2,1,1,1},5)", 0.583],
    ["=STANDARDIZE(42,40,1.5)", 1.333333],
    ["=NORMDIST(42,40,1.5,TRUE)", 0.9087888],
    ["=NORM.DIST(42,40,1.5,FALSE)", 0.10934, 5],
    ["=NORMSDIST(-4)", 0.0000316712, 9],
    ["=NORMSINV(0.9087888)", 1.3333, 4],
    ["=NORMINV(0.908789,40,1.5)", 42.000002, 5],
    ["=NORM.S.INV(0.975)", 1.959963985, 8],
    ["=YEARFRAC(DATE(2012,1,1),DATE(2012,7,30))", 0.58055556],
    ["=YEARFRAC(DATE(2012,1,1),DATE(2012,7,30),1)", 0.57650273],
    ["=YEARFRAC(DATE(2012,7,30),DATE(2012,1,1),3)", 0.57808219],
    ["=SQRTPI(1)", 1.772454],
    ["=SINH(1)", 1.175201],
  ])("%s is %f", (f, want, digits = 6) => expect(Number(calc(f)), f).toBeCloseTo(want, digits));

  it.each([
    ["=DAYS360(DATE(2011,1,30),DATE(2011,2,1))", "1"],
    ["=DAYS360(DATE(2011,1,1),DATE(2011,12,31))", "360"],
    ["=DAYS360(DATE(2011,1,1),DATE(2011,12,31),TRUE)", "359"],
    ["=NETWORKDAYS.INTL(DATE(2006,1,1),DATE(2006,1,31))", "22"],
    ["=NETWORKDAYS.INTL(DATE(2006,2,28),DATE(2006,1,31))", "-21"],
    ["=NETWORKDAYS.INTL(DATE(2006,1,1),DATE(2006,2,1),7,{38719,38733})", "22"],
    ['=NETWORKDAYS.INTL(DATE(2006,1,1),DATE(2006,2,1),"0010001",{38719,38733})', "20"],
    ["=WORKDAY.INTL(DATE(2012,1,1),90,11)", "41013"],
    ["=WORKDAY.INTL(DATE(2012,1,1),30,17)", "40944"],
    ['=WORKDAY.INTL(DATE(2012,1,1),1,"1111111")', "#VALUE!"],
    ["=ROMAN(499,0)", "CDXCIX"],
    ["=ROMAN(499,1)", "LDVLIV"],
    ["=ROMAN(499,2)", "XDIX"],
    ["=ROMAN(499,3)", "VDIV"],
    ["=ROMAN(499,FALSE)", "ID"],
    ["=ROMAN(3888)", "MMMDCCCLXXXVIII"],
    ['=ARABIC("mcmxii")', "1912"],
    ['=ARABIC("-LVII")', "-57"],
    ['=ARABIC("no")', "#VALUE!"],
    ["=BASE(15,2,10)", "0000001111"],
    ['=DECIMAL("FF",16)', "255"],
    ['=DECIMAL("12",2)', "#NUM!"],
    ["=DEC2BIN(9,4)", "1001"],
    ["=DEC2BIN(-100)", "1110011100"],
    ["=DEC2BIN(512)", "#NUM!"],
    ["=DEC2HEX(100,4)", "0064"],
    ["=DEC2HEX(-54)", "FFFFFFFFCA"],
    ["=DEC2HEX(64,1)", "#NUM!"],
    ["=DEC2OCT(-100)", "7777777634"],
    ['=HEX2DEC("FFFFFFFF5B")', "-165"],
    ["=BIN2DEC(1111111111)", "-1"],
    ["=BIN2HEX(11111011,4)", "00FB"],
    ["=OCT2DEC(8)", "#NUM!"],
    ["=BITAND(13,25)", "9"],
    ["=BITOR(23,10)", "31"],
    ["=BITXOR(5,3)", "6"],
    ["=BITLSHIFT(4,2)", "16"],
    ["=BITRSHIFT(13,2)", "3"],
    ["=BITAND(-1,1)", "#NUM!"],
    ["=CEILING.MATH(24.3,5)", "25"],
    ["=CEILING.MATH(-8.1,2)", "-8"],
    ["=CEILING.MATH(-5.5,2,-1)", "-6"],
    ["=FLOOR.MATH(-8.1,2)", "-10"],
    ["=FLOOR.MATH(-5.5,2,-1)", "-4"],
    ["=COMBINA(4,3)", "20"],
    ["=COMBINA(10,3)", "220"],
    ["=COMBINA(0,0)", "1"],
    ["=MULTINOMIAL(2,3,4)", "1260"],
    ["=FACTDOUBLE(7)", "105"],
    ["=DELTA(5,4)", "0"],
    ["=GESTEP(5,4)", "1"],
    ["=ERROR.TYPE(NA())", "7"],
    ["=ERROR.TYPE(1)", "#N/A"],
    ["=AVERAGEA(A1:A5)", "1.75"],
    ["=MAXA(A3:A4)", "1"],
    ["=MINA(A1:A5)", "0"],
    ["=N(A3)", "1"],
    ["=N(A2)&T(A2)&T(A1)", "0text"],
    // Pairs with a text or an empty cell are left out; ranges of other sizes don't fit.
    ["=SLOPE(B1:B5,A1:A5)", "#DIV/0!"],
    ["=SUMXMY2(A1:A5,B1:B5)", "81"],
    ["=CORREL(A1:A5,B1:B4)", "#N/A"],
    ["=NORMSINV(1)", "#NUM!"],
    ["=IPMT(0.1,4,3,8000)", "#NUM!"],
    ["=XIRR({1,2},{39448,39508})", "#NUM!"],
    ["=SUMPRODUCT(BITAND({1,2,3},1))", "2"],
  ])("%s gives %s", (f, want) => expect(calc(f), f).toBe(want));

  it("split every payment of a loan into interest and the rest", () => {
    for (const type of [0, 1]) {
      let [left, interest] = [9000, 0];
      const pmt = Number(calc(`=PMT(0.02,12,9000,0,${type})`));
      for (let k = 1; k <= 12; k++) {
        // Paid at the start of a month, the first payment holds no interest.
        const due = type && k === 1 ? 0 : -left * 0.02;
        expect(Number(calc(`=IPMT(0.02,${k},12,9000,0,${type})`))).toBeCloseTo(due, 6);
        expect(Number(calc(`=PPMT(0.02,${k},12,9000,0,${type})`))).toBeCloseTo(pmt - due, 6);
        interest += due;
        left += pmt - due;
      }
      expect(left).toBeCloseTo(0, 6);
      expect(Number(calc(`=CUMIPMT(0.02,12,9000,1,12,${type})`))).toBeCloseTo(interest, 6);
      expect(Number(calc(`=CUMPRINC(0.02,12,9000,1,12,${type})`))).toBeCloseTo(-9000, 6);
    }
  });

  it("stay quick with what a damaged or hostile file may hold", () => {
    const huge: EvalContext = { ...ctx, extent: () => ({ rows: 1_048_576, cols: 1 }), cell: (_, r) => (r < 3 ? r : null) };
    const start = performance.now();
    // Whole sheets hold billions of empty cells.
    expect(displayValue(evaluate(parseFormula("=SUMXMY2(A1:XFD100000,A1:XFD100000)"), huge))).toBe("0");
    expect(displayValue(evaluate(parseFormula("=ARABIC(A1)"), { ...ctx, cell: () => `x${" ".repeat(200_000)}q` }))).toBe("#VALUE!");
    expect(performance.now() - start).toBeLessThan(5000);
    for (const p of [1e-300, 1e-20, 1e-5, 0.02, 0.3, 0.5, 0.7, 0.999]) expect(normal(normalInverse(p)) / p).toBeCloseTo(1, 9);
    let last = -Infinity;
    for (let i = 1; i < 2000; i++) {
      const z = normalInverse(i / 2000);
      expect(z).toBeGreaterThan(last);
      last = z;
    }
  });

  it("have the names files give them", () => {
    expect(fileFormula("=NORM.DIST(1,0,1,TRUE)+NORMDIST(1,0,1,TRUE)+BASE(2,2)")).toBe("=_xlfn.NORM.DIST(1,0,1,TRUE)+NORMDIST(1,0,1,TRUE)+_xlfn.BASE(2,2)");
    expect(typedFormula("=_xlfn.RRI(1,2,3)")).toBe("=RRI(1,2,3)");
    const odf = "of:=LEGACY.NORMSDIST(1)+COM.MICROSOFT.NORM.S.INV(0.5)+BASE(2;2)";
    expect(toOdf("=NORMSDIST(1)+NORM.S.INV(0.5)+BASE(2,2)")).toBe(odf);
    expect(fromOdf(odf)).toBe("=NORMSDIST(1)+NORM.S.INV(0.5)+BASE(2,2)");
  });

  it("are saved and read back in every format", () => {
    const old = [
      "=IPMT(0.1/12,1,36,8000)", "=PPMT(0.1/12,1,24,2000)", "=ISPMT(0.1,1,3,8000)", "=SLN(30000,7500,10)", "=SYD(30000,7500,10,1)", "=DB(1000,100,6,1,7)", "=DDB(2400,300,10,2)", "=MIRR(A1:B1,0.1,0.12)",
      "=NORMDIST(42,40,1.5,TRUE)", "=NORMSDIST(1)", "=NORMINV(0.9,40,1.5)", "=NORMSINV(0.9)", "=STANDARDIZE(42,40,1.5)", "=CORREL(A1:B1,A1:B1)", "=FORECAST(3,A1:B1,A1:B1)", "=AVEDEV(A1:B1)", "=DEVSQ(A1:B1)",
      "=HARMEAN(1,2)", "=TRIMMEAN(A1:B1,0.1)", "=PERCENTRANK(A1:B1,1)", "=AVERAGEA(A1:B1)", "=DAYS360(1,400)", "=ROMAN(499)", "=SINH(1)", "=N(A1)", "=T(A1)", "=ERROR.TYPE(1/0)",
    ];
    const newer = ["=NORM.S.INV(0.9)", "=NETWORKDAYS.INTL(1,400,11)", "=RRI(96,10000,11000)", "=XNPV(0.1,A1:B1,C1:D1)", '=HEX2DEC("FF")', "=CEILING.MATH(2.5)"];
    const formulas = [...old, ...newer];
    const book: EditBook = { sheets: [{ name: "S", cells: [["-5", "7", "100", "200"], ...formulas.map((f) => [f])] }] };
    const calculator = new Calculator(book);
    const shown = formulas.map((_, i) => calculator.display(0, i + 1, 0));
    expect(shown.filter((x) => x.startsWith("#"))).toEqual([]);
    const x = xlsxSheets(book, calculator);
    const o = odsSheets(book, calculator);
    const l = xlsSave(book, calculator);
    const files: [Sheet, string[]][] = [
      [readXlsx(writeXlsx(x.sheets, { numbers: true, header: false, cell: x.cell }), { formulas: true }).sheets[0]!, formulas],
      [readOds(writeOds(o.sheets, { types: true, header: false, formula: o.formula }), { formulas: true }).sheets[0]!, formulas],
      // Functions newer than Excel 2003 are kept as their values there.
      [readXls(writeXls(l.sheets, { types: true, header: false, styles: true, formula: l.formula }), { formulas: true }).sheets[0]!, old],
    ];
    for (const [sheet, want] of files) {
      const opened = bookFromSheets([sheet]);
      expect(opened.sheets[0]!.cells.slice(1).map((r) => r[0]!).filter((raw) => raw.startsWith("="))).toEqual(want);
      const again = new Calculator(opened);
      expect(formulas.map((_, i) => again.display(0, i + 1, 0))).toEqual(shown);
    }
  });
});
