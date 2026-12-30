import { describe, expect, it } from "vitest";
import { readXlsx, writeXlsx } from "../../tools/office/xlsx";
import { displayValue, evaluate, FUNCTIONS, parseFormula, wildTest, type EvalContext, type Scalar } from "../../tools/office/sheet/formula";
import { fileFormula, MORE, typedFormula } from "../../tools/office/sheet/functions";
import { bookFromSheets, Calculator, literalCell, xlsxSheets } from "../../tools/office/sheet/model";

const sheets: Record<string, string[][]> = {
  Sales: [
    ["Region", "Item", "Units", "Price"],
    ["North", "Tea", "10", "2.5"],
    ["South", "Tea", "20", "3"],
    ["North", "Coffee", "30", "4"],
    ["South", "Coffee", "40", "=1/0"],
    ["East", "", "20", "1"],
  ],
  // Sorted prices, then cash flows, then marks.
  Lists: [
    ["0", "A", "-1000", "2"],
    ["50", "B", "300", "4"],
    ["70", "C", "420", "4"],
    ["90", "D", "680", "4"],
    ["", "", "", "5"],
    ["", "", "", "5"],
    ["", "", "", "7"],
    ["", "", "", "9"],
  ],
};
const ctx = (sheet: string): EvalContext => ({
  sheet,
  at: { row: 6, col: 2 },
  extent: (s) => (sheets[s] ? { rows: sheets[s]!.length, cols: Math.max(...sheets[s]!.map((r) => r.length)) } : null),
  cell: (s, r, c): Scalar => {
    const raw = sheets[s]?.[r]?.[c] ?? "";
    return raw.startsWith("=") ? evaluate(parseFormula(raw), ctx(s)) : literalCell(raw);
  },
});
const calc = (f: string) => displayValue(evaluate(parseFormula(f), ctx("Sales")));
const near = (f: string, want: number, digits = 6) => expect(Number(calc(f)), f).toBeCloseTo(want, digits);

describe("more spreadsheet functions", () => {
  it("are all in the list the page shows, once each", () => {
    expect(Object.keys(MORE).filter((x) => !(FUNCTIONS as readonly string[]).includes(x))).toEqual([]);
    expect(new Set(FUNCTIONS).size).toBe(FUNCTIONS.length);
    for (const f of FUNCTIONS) expect(calc(`=${f}(1,1,1)`), f).not.toBe("#NAME?");
  });

  it.each([
    ['=COUNTIFS(A2:A6,"North",C2:C6,">10")', "1"],
    ['=COUNTIFS(B2:B10,"")', "5"],
    ['=COUNTIF(B2:B10,"")', "5"],
    ['=COUNTIF(B2:B10,"<>Tea")', "7"],
    ['=COUNTIFS(A2:A6,"North",C2:C5,">10")', "#VALUE!"],
    ['=SUMIFS(C2:C6,A2:A6,"North",B2:B6,"T*")', "10"],
    ['=SUMIFS(D2:D6,B2:B6,"Tea")', "5.5"],
    ['=SUMIFS(D2:D6,B2:B6,"Coffee")', "#DIV/0!"],
    ['=AVERAGEIFS(C2:C6,A2:A6,"South")', "30"],
    ['=AVERAGEIFS(C2:C6,A2:A6,"West")', "#DIV/0!"],
    ['=MAXIFS(C2:C6,B2:B6,"Tea")', "20"],
    ['=MINIFS(C2:C6,B2:B6,"Coffee")', "30"],
    ['=MAXIFS(C2:C6,B2:B6,"Milk")', "0"],
    ['=IFS(C2>10,"big",C2>5,"mid")', "mid"],
    ['=IFS(FALSE,1)', "#N/A"],
    ['=SWITCH(B2,"Coffee",1,"tea",2,3)', "2"],
    ['=SWITCH(9,1,"a","other")', "other"],
    ['=SWITCH(9,1,"a")', "#N/A"],
    ['=IFNA(NA(),"none")', "none"],
    ['=IFNA(1/0,"none")', "#DIV/0!"],
    ["=ISNA(NA())", "TRUE"],
    ["=ISERR(NA())", "FALSE"],
    ["=ISERR(D5)", "TRUE"],
    ["=ISEVEN(-3.5)", "FALSE"],
    ["=ISODD(-3.5)", "TRUE"],
    ["=ISLOGICAL(TRUE())", "TRUE"],
  ])("conditions: %s gives %s", (f, want) => expect(calc(f)).toBe(want));

  it.each([
    ['=XLOOKUP("coffee",B2:B6,C2:C6)', "30"],
    ['=XLOOKUP("coffee",B2:B6,C2:C6,,0,-1)', "40"],
    ['=XLOOKUP("Milk",B2:B6,C2:C6)', "#N/A"],
    ['=XLOOKUP("Milk",B2:B6,C2:C6,"none")', "none"],
    ['=XLOOKUP("T*",B2:B6,C2:C6)', "#N/A"],
    ['=XLOOKUP("C*",B2:B6,C2:C6,,2)', "30"],
    ['=XLOOKUP("Units",A1:D1,A3:D3)', "20"],
    ['=SUM(XLOOKUP("South",A2:A6,C2:D6))', "23"],
    ['=XLOOKUP("South",A2:A6,C2:C5)', "#VALUE!"],
    ["=XLOOKUP(75,Lists!A1:A4,Lists!B1:B4,,-1)", "C"],
    ["=XLOOKUP(75,Lists!A1:A4,Lists!B1:B4,,1)", "D"],
    ["=XLOOKUP(-5,Lists!A1:A4,Lists!B1:B4,,-1)", "#N/A"],
    ['=XMATCH("South",A2:A6)', "2"],
    ["=XMATCH(20,C2:C6,0,-1)", "5"],
    ["=LOOKUP(75,Lists!A1:A4,Lists!B1:B4)", "C"],
    ["=LOOKUP(95,Lists!A1:B4)", "D"],
    ["=LOOKUP(-1,Lists!A1:B4)", "#N/A"],
    ["=ROW()", "7"],
    ["=COLUMN()", "3"],
    ["=ROW(B12)", "12"],
    ["=COLUMN(D1:F2)", "4"],
    ["=ROWS(A1:B50)", "50"],
    ["=COLUMNS(A1:F1)", "6"],
  ])("lookups: %s gives %s", (f, want) => expect(calc(f)).toBe(want));

  it.each([
    ["=STDEV.P(Lists!D1:D8)", "2"],
    ["=VAR.P(Lists!D1:D8)", "4"],
    ["=STDEV.S(5)", "#DIV/0!"],
    ["=MODE(Lists!D1:D8)", "4"],
    ["=MODE.SNGL(1,2,3)", "#N/A"],
    ["=RANK(20,C2:C6)", "3"],
    ["=RANK(20,C2:C6,1)", "2"],
    ["=RANK.AVG(20,C2:C6)", "3.5"],
    ["=RANK(21,C2:C6)", "#N/A"],
    ["=PERCENTILE(C2:C6,0.9)", "36"],
    ["=PERCENTILE.INC(C2:C6,2)", "#NUM!"],
    ["=QUARTILE.INC(C2:C6,1)", "20"],
    ["=GEOMEAN(2,8)", "4"],
    ["=SUMSQ(3,4)", "25"],
    ["=TRUNC(-8.97)", "-8"],
    ["=TRUNC(3.14159,3)", "3.141"],
    ["=EVEN(1.5)", "2"],
    ["=EVEN(-1)", "-2"],
    ["=EVEN(0)", "0"],
    ["=ODD(2)", "3"],
    ["=ODD(0)", "1"],
    ["=ODD(-2)", "-3"],
    ["=LOG(8,2)", "3"],
    ["=LOG(1000)", "3"],
    ["=LN(0)", "#NUM!"],
    ["=LOG(5,1)", "#DIV/0!"],
    ["=ASIN(2)", "#NUM!"],
    ["=DEGREES(PI())", "180"],
    ["=ATAN2(0,0)", "#DIV/0!"],
    ["=FACT(5.9)", "120"],
    ["=FACT(171)", "#NUM!"],
    ["=COMBIN(49,6)", "13983816"],
    ["=COMBIN(3,4)", "#NUM!"],
    ["=PERMUT(5,2)", "20"],
    ["=GCD(24,36)", "12"],
    ["=LCM(4,6,10)", "60"],
    ["=GCD(-1,2)", "#NUM!"],
    ["=QUOTIENT(-10,3)", "-3"],
    ["=MROUND(10,3)", "9"],
    ["=MROUND(1.3,0.2)", "1.4"],
    ["=MROUND(5,-2)", "#NUM!"],
  ])("numbers: %s gives %s", (f, want) => expect(calc(f)).toBe(want));

  it.each([
    ['=TEXT(1234.567,"#,##0.00")', "1,234.57"],
    ['=TEXT(0.285,"0.0%")', "28.5%"],
    ['=TEXT(45352,"yyyy-mm-dd")', "2024-03-01"],
    ['=TEXT(45352,"dddd d mmmm")', "Friday 1 March"],
    ['=TEXT(7,"000")&"-"&TEXT(5,"General")', "007-5"],
    ['=TEXT("word","0.00")', "word"],
    ["=CHAR(65)&CHAR(128)", "A€"],
    ["=CHAR(0)", "#VALUE!"],
    ['=CODE("Apple")', "65"],
    ['=CODE("€")', "128"],
    ['=UNICODE("ş")', "351"],
    ["=UNICHAR(128512)", "😀"],
    ['=CLEAN("a"&CHAR(10)&"b")', "ab"],
    ['=TEXTBEFORE("a-b-c","-")', "a"],
    ['=TEXTBEFORE("a-b-c","-",-1)', "a-b"],
    ['=TEXTAFTER("a-b-c","-")', "b-c"],
    ['=TEXTAFTER("a-b-c","-",-1)', "c"],
    ['=TEXTAFTER("a-b-c","-",5)', "#N/A"],
    ['=TEXTAFTER("a-b-c","-",5,0,0,"no")', "no"],
    ['=TEXTBEFORE("abc","-",1,0,1)', "abc"],
    ['=TEXTBEFORE("1X2","x")', "#N/A"],
    ['=TEXTBEFORE("1X2","x",1,1)', "1"],
    ['=SEARCH("b?d","abcbxd")', "4"],
    ['=SEARCH("~?","İa?")', "3"],
    ['=SEARCH("a","İa")', "2"],
    ['=SEARCH("a","banana",3)', "4"],
  ])("text: %s gives %s", (f, want) => expect(calc(f)).toBe(want));

  it.each([
    ["=HOUR(TIME(14,30,15))&MINUTE(TIME(14,30,15))&SECOND(TIME(14,30,15))", "143015"],
    ["=TIME(25,0,0)*24", "1"],
    ["=WEEKDAY(DATE(2024,3,1))", "6"],
    ["=WEEKDAY(DATE(2024,3,1),2)", "5"],
    ["=WEEKDAY(DATE(2024,3,1),3)", "4"],
    ["=WEEKDAY(DATE(2024,3,3),17)", "1"],
    ["=WEEKDAY(1,5)", "#NUM!"],
    ["=WEEKNUM(DATE(2012,3,9))", "10"],
    ["=WEEKNUM(DATE(2012,3,9),2)", "11"],
    ["=ISOWEEKNUM(DATE(2021,1,3))", "53"],
    ["=ISOWEEKNUM(DATE(2024,12,30))", "1"],
    ["=EDATE(DATE(2024,1,31),1)=DATE(2024,2,29)", "TRUE"],
    ["=EDATE(DATE(2024,3,15),-15)=DATE(2022,12,15)", "TRUE"],
    ["=EOMONTH(DATE(2024,1,5),1)=DATE(2024,2,29)", "TRUE"],
    ["=EOMONTH(10,-3)", "#NUM!"],
    ["=DAYS(DATE(2021,3,15),DATE(2021,2,1))", "42"],
    ['=DATEDIF(DATE(2001,6,1),DATE(2002,8,15),"D")', "440"],
    ['=DATEDIF(DATE(2001,6,1),DATE(2002,8,15),"YD")', "75"],
    ['=DATEDIF(DATE(2000,5,20),DATE(2024,5,19),"y")', "23"],
    ['=DATEDIF(DATE(2000,5,20),DATE(2024,5,19),"ym")', "11"],
    ['=DATEDIF(DATE(2000,5,20),DATE(2024,5,19),"md")', "29"],
    ['=DATEDIF(2,1,"d")', "#NUM!"],
    ["=NETWORKDAYS(DATE(2012,10,1),DATE(2013,3,1))", "110"],
    ["=NETWORKDAYS(DATE(2012,10,1),DATE(2013,3,1),DATE(2012,11,22))", "109"],
    ["=NETWORKDAYS(DATE(2024,3,8),DATE(2024,3,4))", "-5"],
    ["=WORKDAY(DATE(2008,10,1),151)=DATE(2009,4,30)", "TRUE"],
    ["=WORKDAY(DATE(2024,3,1),1,DATE(2024,3,4))=DATE(2024,3,5)", "TRUE"],
    ["=WORKDAY(DATE(2024,3,4),-1)=DATE(2024,3,1)", "TRUE"],
  ])("dates: %s gives %s", (f, want) => expect(calc(f)).toBe(want));

  it("finds wildcards in good time, whatever a file asks for", () => {
    const text = `REPT("a",30000)`;
    const start = performance.now();
    expect(calc(`=SEARCH("${"*a".repeat(120)}*b",${text})`)).toBe("#VALUE!");
    expect(calc(`=COUNTIF(A2:A6,"${"*a".repeat(60)}*b")`)).toBe("0");
    expect(calc(`=XMATCH("${"a*".repeat(100)}b",A2:A6,2)`)).toBe("#N/A");
    expect(calc(`=SEARCH("${"*a".repeat(400)}",${text})`)).toBe("#VALUE!");
    expect(performance.now() - start).toBeLessThan(2000);
    expect(calc('=SEARCH("*b?","aabcab")')).toBe("1");
    expect(calc('=SEARCH("b*a","aabcab")')).toBe("3");
    expect(calc('=SEARCH("",  "abc")')).toBe("1");
    const match = (p: string, t: string) => wildTest(p)(t);
    for (const [p, t, want] of [["a*a", "a", false], ["a*a", "aa", true], ["*", "", true], ["a**b", "ab", true], ["?", "", false], ["*a?c*", "xxabcabd", true], ["ab*bc", "abc", false], ["~**", "*x", true], ["İ?", "İa", true], ["(a+)+", "(A+)+", true]] as const) expect(match(p, t), `${p} ${t}`).toBe(want);
  });

  it("gives an error for number formats no program shows", () => {
    expect(calc(`=TEXT(1,"0.${"0".repeat(101)}")`)).toBe("#VALUE!");
    expect(calc(`=TEXT(1,"0${"%".repeat(200)}${",".repeat(200)}")`)).toBe("#VALUE!");
    expect(calc('=TEXT(0.5,"0.000000000000000000000000000000")')).toBe("0.500000000000000000000000000000");
  });

  it("works out loans and savings", () => {
    near("=PMT(0.08/12,10,10000)", -1037.0321, 4);
    near("=PMT(0.08/12,10,10000,0,1)", -1030.1643, 4);
    near("=PMT(0,10,1000)", -100);
    near("=FV(0.06/12,10,-200,-500,1)", 2581.4034, 4);
    near("=PV(0.08/12,240,500)", -59777.1459, 4);
    near("=NPER(0.12/12,-100,-1000,10000,1)", 59.6738657, 6);
    near("=RATE(48,-200,8000)", 0.0077014725, 9);
    near("=NPV(0.1,-10000,3000,4200,6800)", 1188.4434, 4);
    near("=IRR(Lists!C1:C4)", 0.163406, 5);
    expect(calc("=IRR(C2:C6)")).toBe("#NUM!");
    near("=STDEV(Lists!D1:D8)", 2.1380899);
    near("=SIN(RADIANS(30))+COS(0)+TAN(0)+EXP(LN(2))", 3.5);
  });
});

describe("function names in files", () => {
  it("get Excel's prefix when saved and lose it when opened, but not inside text", () => {
    expect(fileFormula('concat(A1,"IFS(")&SUM(1)&\'IFS (\'!A1&Stdev.s (B1:B2)')).toBe('_xlfn.CONCAT(A1,"IFS(")&SUM(1)&\'IFS (\'!A1&_xlfn.STDEV.S (B1:B2)');
    expect(typedFormula('=_xlfn.IFNA(_xlfn.XLOOKUP(1,A1:A2,B1:B2),"_xlfn.IFS(")+_xlfn._xlws.FILTER(A1,1)')).toBe('=IFNA(XLOOKUP(1,A1:A2,B1:B2),"_xlfn.IFS(")+_xlfn._xlws.FILTER(A1,1)');
  });

  it("survive a round trip through XLSX", () => {
    const book = bookFromSheets([{ name: "S", rows: [["1", "a"], ["2", "b"]] }]);
    book.sheets[0]!.cells[0]!.push("=XLOOKUP(2,A1:A2,B1:B2)", "=ROW()", "=_xlfn.LET(1)");
    const { sheets: out, cell } = xlsxSheets(book, new Calculator(book));
    const read = readXlsx(writeXlsx(out, { numbers: true, header: false, cell }), { formulas: true }).sheets;
    expect(read[0]!.formulas![0]!.slice(2)).toEqual(["=_xlfn.XLOOKUP(2,A1:A2,B1:B2)", "=ROW()", "=_xlfn.LET(1)"]);
    expect(read[0]!.rows[0]!.slice(2, 4)).toEqual(["b", "1"]);
    expect(bookFromSheets(read).sheets[0]!.cells[0]!.slice(2)).toEqual(["=XLOOKUP(2,A1:A2,B1:B2)", "=ROW()", "=_xlfn.LET(1)"]);
  });
});
