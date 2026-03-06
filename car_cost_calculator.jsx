import { useState } from "react";

const API_URL = "https://api.anthropic.com/v1/messages";

const INITIAL_PARAMS = {
  carPrice: 90000,
  downPayment: 10000,
  currentKm: 60000,       // odometer at time of purchase
  loanInterest: 3.0,
  loanMonths: 36,
  annualKm: 35000,
  fuelConsumption: 17,
  fuelPrice: 6.2,
  annualMaintenance: 5000,
  annualTest: 2500,
  annualInsurance: 3500,
  monthlyReimbursement: 528,
  lostWorkDays: 4,
  dailyWage: 1200,
  wfhDaysPerWeek: 0,
};

function formatILS(n) {
  return Math.round(n).toLocaleString("he-IL") + " ₪";
}

function calcPMT(annualRate, nper, pv) {
  if (annualRate === 0) return pv / nper;
  const r = annualRate / 100 / 12;
  return (pv * r * Math.pow(1 + r, nper)) / (Math.pow(1 + r, nper) - 1);
}

function effectiveAnnualKm(params) {
  const wfhFraction = Math.min(params.wfhDaysPerWeek / 5, 1);
  return params.annualKm * (1 - wfhFraction * 0.4);
}

// Israeli used-car residual value model:
//   Base depreciation: ~13% per year (compound) from purchase price
//   Km penalty: 1% per 10,000 km above expected (15,000 km/year × car age at sale), max 20%
function calcResidualValue(carPrice, carYear, currentKm, annualKmEffective, yearsOwned) {
  const carAgeAtSale   = (new Date().getFullYear() - parseInt(carYear || 2019)) + yearsOwned;
  const totalKmAtSale  = currentKm + annualKmEffective * yearsOwned;
  const expectedKm     = 15000 * carAgeAtSale;
  const ageFactor      = Math.pow(1 - 0.13, yearsOwned);
  const kmOver         = Math.max(0, totalKmAtSale - expectedKm);
  const kmPenalty      = Math.min(0.20, (kmOver / 10000) * 0.01);
  return carPrice * ageFactor * (1 - kmPenalty);
}

// Standard leasing formula (money-factor method):
//   monthly = depreciation_charge + finance_charge
function calcLeasing(carPrice, residualValue, annualRate, months) {
  const depreciation  = (carPrice - residualValue) / months;
  const financeCharge = (carPrice + residualValue) * (annualRate / 2400);
  return depreciation + financeCharge;
}

function computeScenario(params, carPrice, downPayment, loanAmount, monthlyLease, residualValue) {
  const km               = effectiveAnnualKm(params);
  const monthlyFuel      = ((km / 12) / 100) * params.fuelConsumption * params.fuelPrice;
  const monthlyLoan      = calcPMT(params.loanInterest, params.loanMonths, loanAmount);
  const monthlyInsurance = params.annualInsurance / 12;
  const monthlyTest      = params.annualTest / 12;
  const monthlyMaint     = params.annualMaintenance / 12;
  const wfhFraction      = Math.min(params.wfhDaysPerWeek / 5, 1);
  const monthlyReimb     = params.monthlyReimbursement * (1 - wfhFraction);
  const monthlyLostWork  = (params.lostWorkDays * params.dailyWage) / 12;
  const monthlyOwn       = monthlyFuel + monthlyLoan + monthlyInsurance + monthlyTest
                         + monthlyMaint - monthlyReimb + monthlyLostWork;
  const total3Gross      = monthlyOwn * 36 + downPayment;
  const net3Own          = total3Gross - residualValue;
  const total3Lease      = monthlyLease * 36;
  return {
    carPrice, downPayment, loanAmount, residualValue,
    monthlyFuel, monthlyLoan, monthlyInsurance, monthlyTest,
    monthlyMaint, monthlyReimb, monthlyLostWork, monthlyOwn,
    monthlyLease, total3Gross, net3Own, total3Lease,
    saving3: total3Lease - net3Own,
    effectiveKm: km,
  };
}

function computeResults(params, carYear, fetchedLeasingMonthly) {
  const km = effectiveAnnualKm(params);

  // ── Period 1 (years 1–3): used car, leasing = same car equivalent ──
  const residual1    = calcResidualValue(params.carPrice, carYear, params.currentKm, km, 3);
  const loanAmount1  = Math.max(0, params.carPrice - params.downPayment);
  // Leasing on the used car (same price level, used car depreciation basis)
  const leasing1     = calcLeasing(params.carPrice, residual1, params.loanInterest, params.loanMonths);
  const s1 = computeScenario(params, params.carPrice, params.downPayment, loanAmount1, leasing1, residual1);

  // ── Period 2 (years 4–6): buy same-level used car with sale proceeds ──
  // Residual after 3 more years: this new used car also has currentKm at purchase
  const residual2    = calcResidualValue(params.carPrice, carYear, params.currentKm, km, 3);
  const downPayment2 = residual1;   // proceeds from selling period-1 car
  const loanAmount2  = Math.max(0, params.carPrice - downPayment2);
  // Leasing in period 2 = NEW car of same level (fetched from market), else formula fallback
  const leasing2     = fetchedLeasingMonthly
    || calcLeasing(params.carPrice, residual2, params.loanInterest, params.loanMonths);
  const s2 = computeScenario(params, params.carPrice, downPayment2, loanAmount2, leasing2, residual2);

  return { s1, s2, residual1, totalSaving: s1.saving3 + s2.saving3 };
}

const INP = {
  width: "100%", padding: "9px 12px", borderRadius: "7px",
  border: "1.5px solid #334155", fontSize: "14px", direction: "rtl",
  background: "#0f172a", color: "#f1f5f9", outline: "none",
  fontFamily: "inherit",
};
const LBL = {
  fontSize: "10px", fontWeight: 700, color: "#64748b",
  marginBottom: "4px", display: "block", letterSpacing: "0.05em",
};

export default function App() {
  const [car, setCar] = useState({ manufacturer: "", model: "", year: "" });
  const [params, setParams] = useState(INITIAL_PARAMS);
  const [loading, setLoading] = useState(false);
  const [fetched, setFetched] = useState(null);
  const [results, setResults] = useState(null);
  const [error, setError] = useState(null);

  function updParam(key, val) {
    const next = { ...params, [key]: parseFloat(val) || 0 };
    setParams(next);
    if (fetched) setResults(computeResults(next, car.year, fetched.leasingMonthly));
  }

  const [loadingStep, setLoadingStep] = useState("");

  async function fetchCarData() {
    if (!car.manufacturer || !car.model || !car.year) {
      setError("נא למלא יצרן, דגם ושנת יצור");
      return;
    }
    setLoading(true);
    setError(null);
    setLoadingStep("מחפש נתוני רכב...");
    try {
      const prompt = `אתה עוזר פיננסי ישראלי. חפש באינטרנט את כל הנתונים הבאים עבור הרכב: ${car.manufacturer} ${car.model} שנת ${car.year} בשוק הישראלי.

חפש בנפרד כל אחד מהנושאים הבאים:
1. מחיר יד שנייה ממוצע בישראל לרכב זה (${car.year}) - חפש ב-yad2.co.il, winwin.co.il או auto1.co.il
2. צריכת דלק משולבת (ליטר ל-100 ק"מ) - לפי מפרט יצרן או בדיקות
3. מחיר ליטר בנזין 95 בישראל כיום
4. עלות ביטוח שנתית ממוצעת לרכב זה בישראל - חפש ב-direct.co.il, harel.co.il או השוואת ביטוח
5. עלות טסט שנתי בישראל (מחיר מוסדר)
6. השערת עלות תחזוקה שנתית לפי סוג הרכב (מותג יפני/גרמני/קוריאני, גיל, קוביית מנוע)
7. עלות ליסינג פרטי חודשי לדגם החדש ביותר של ${car.manufacturer} ${car.model} (הגרסה הבסיסית/entry) - חפש ב-leasing.co.il, carleasing.co.il או אתרי ליסינג ישראלים

החזר JSON בלבד, ללא markdown, ללא טקסט לפני או אחרי:
{
  "carFullName": "<שם מלא של הרכב>",
  "carPrice": <מחיר יד שנייה בשקלים, מספר שלם>,
  "carPriceSource": "<מקור>",
  "fuelConsumption": <ליטר ל-100 קמ, מספר עשרוני>,
  "fuelConsumptionSource": "<מקור>",
  "fuelPrice": <מחיר ליטר בנזין 95 היום, מספר עשרוני>,
  "fuelPriceSource": "<מקור>",
  "annualInsurance": <עלות ביטוח שנתי בשקלים, מספר שלם>,
  "annualInsuranceSource": "<מקור>",
  "annualTest": <עלות טסט שנתי בשקלים, מספר שלם>,
  "annualTestSource": "<מקור>",
  "annualMaintenance": <עלות תחזוקה שנתית משוערת בשקלים, מספר שלם>,
  "annualMaintenanceNotes": "<הסבר לאמידה>",
  "leasingMonthly": <ליסינג חודשי לדגם חדש בסיסי בשקלים, מספר שלם>,
  "leasingSource": "<מקור>",
  "leasingModelYear": "<שנת הדגם החדש שנמצא>",
  "notes": "<הערות כלליות>"
}`;

      setLoadingStep("שולח שאילתה לחיפוש...");
      const res = await fetch(API_URL, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          model: "claude-sonnet-4-20250514",
          max_tokens: 2000,
          tools: [{ type: "web_search_20250305", name: "web_search" }],
          messages: [{ role: "user", content: prompt }],
        }),
      });

      setLoadingStep("מעבד תוצאות...");
      const data = await res.json();
      const text = data.content.filter(b => b.type === "text").map(b => b.text).join("");
      const match = text.match(/\{[\s\S]*\}/);
      if (!match) throw new Error("לא התקבל JSON תקין מהשרת");
      const parsed = JSON.parse(match[0]);
      setFetched(parsed);

      const next = {
        ...params,
        carPrice:          parsed.carPrice          || params.carPrice,
        fuelConsumption:   parsed.fuelConsumption   || params.fuelConsumption,
        fuelPrice:         parsed.fuelPrice         || params.fuelPrice,
        annualInsurance:   parsed.annualInsurance   || params.annualInsurance,
        annualTest:        parsed.annualTest        || params.annualTest,
        annualMaintenance: parsed.annualMaintenance || params.annualMaintenance,
      };
      setParams(next);
      setResults(computeResults(next, car.year, parsed.leasingMonthly));
    } catch (e) {
      setError("שגיאה: " + e.message);
    } finally {
      setLoading(false);
      setLoadingStep("");
    }
  }

  const FIELDS = [
    { sec: "🚘 רכישת הרכב" },
    { key: "carPrice",          label: "מחיר רכב",                    unit: "₪",           fetched: true },
    { key: "currentKm",         label: "ק\"מ נוכחיים ברכב",            unit: "ק\"מ",         derived: p => `בסוף 3 שנים: ${Math.round(p.currentKm + effectiveAnnualKm(p) * 3).toLocaleString()} ק"מ` },
    { key: "downPayment",       label: "הון עצמי ראשוני (מקדמה)",     unit: "₪",           derived: p => p.downPayment >= p.carPrice ? "✅ רכישה במזומן — אין הלוואה" : `הלוואה: ${formatILS(Math.max(0, p.carPrice - p.downPayment))}` },
    { key: "loanInterest",      label: "ריבית הלוואה שנתית",          unit: "%" },
    { key: "loanMonths",        label: "תקופת הלוואה",                unit: "חודשים" },
    { sec: "⛽ נסיעה ודלק" },
    { key: "annualKm",          label: "ק\"מ שנתי כולל",              unit: "ק\"מ" },
    { key: "fuelConsumption",   label: "צריכת דלק",                   unit: "ל׳/100ק\"מ",  fetched: true },
    { key: "fuelPrice",         label: "מחיר ליטר בנזין 95",          unit: "₪",           fetched: true },
    { sec: "🏠 עבודה" },
    { key: "wfhDaysPerWeek",    label: "ימי עבודה מהבית בשבוע",       unit: "ימים (0–5)" },
    { key: "lostWorkDays",      label: "ימי עבודה אבודים לתיקונים",   unit: "ימים/שנה" },
    { key: "dailyWage",         label: "שכר יומי",                    unit: "₪" },
    { key: "monthlyReimbursement", label: "החזר אחזקה (חודשי)",       unit: "₪" },
    { sec: "🔧 עלויות קבועות" },
    { key: "annualInsurance",   label: "ביטוח שנתי",                  unit: "₪",           fetched: true },
    { key: "annualTest",        label: "טסט שנתי",                    unit: "₪",           fetched: true },
    { key: "annualMaintenance", label: "תחזוקה שנתית (משוערת)",       unit: "₪",           fetched: true },
    { sec: "🏢 ליסינג (חישוב אוטומטי)" },
  ];

  return (
    <div dir="rtl" style={{ fontFamily: "'Segoe UI','Noto Sans Hebrew',Arial,sans-serif", background: "#0f172a", minHeight: "100vh", color: "#f1f5f9" }}>
      <div style={{ background: "linear-gradient(100deg,#1e3a8a,#0369a1)", padding: "18px 28px", borderBottom: "1px solid rgba(255,255,255,0.08)" }}>
        <div style={{ maxWidth: "1100px", margin: "0 auto", display: "flex", alignItems: "center", gap: "12px" }}>
          <span style={{ fontSize: "28px" }}>🚗</span>
          <div>
            <div style={{ fontSize: "18px", fontWeight: 800 }}>מחשבון כדאיות רכב</div>
            <div style={{ fontSize: "11px", opacity: 0.7 }}>נתוני דלק בזמן אמת • בעלות פרטית מול ליסינג</div>
          </div>
        </div>
      </div>

      <div style={{ maxWidth: "1100px", margin: "0 auto", padding: "20px 16px", display: "grid", gridTemplateColumns: "320px 1fr", gap: "18px", alignItems: "start" }}>

        {/* ── LEFT: inputs ── */}
        <div style={{ display: "flex", flexDirection: "column", gap: "14px" }}>

          {/* Car search card */}
          <div style={{ background: "#1e293b", borderRadius: "12px", padding: "18px", border: "1px solid #334155" }}>
            <div style={{ fontSize: "12px", fontWeight: 700, color: "#38bdf8", marginBottom: "12px" }}>🔍 פרטי הרכב לחיפוש</div>
            {[
              { f: "manufacturer", ph: "לדוגמה: Toyota", lb: "יצרן" },
              { f: "model", ph: "לדוגמה: Corolla", lb: "דגם" },
              { f: "year", ph: "לדוגמה: 2019", lb: "שנת יצור" },
            ].map(({ f, ph, lb }) => (
              <div key={f} style={{ marginBottom: "10px" }}>
                <label style={LBL}>{lb}</label>
                <input
                  style={INP}
                  placeholder={ph}
                  value={car[f]}
                  onChange={e => setCar(p => ({ ...p, [f]: e.target.value }))}
                  onKeyDown={e => e.key === "Enter" && fetchCarData()}
                />
              </div>
            ))}
            <button
              onClick={fetchCarData}
              disabled={loading}
              style={{
                width: "100%", padding: "10px", marginTop: "2px",
                background: loading ? "#1e293b" : "linear-gradient(135deg,#1d4ed8,#0891b2)",
                color: loading ? "#64748b" : "white",
                border: loading ? "1px solid #334155" : "none",
                borderRadius: "7px", fontWeight: 700, fontSize: "13px",
                cursor: loading ? "not-allowed" : "pointer", fontFamily: "inherit",
              }}
            >
              {loading ? (loadingStep || "⏳ מחפש נתונים...") : "🔎 חפש ועדכן נתונים"}
            </button>
            {error && <div style={{ marginTop: "8px", fontSize: "11px", color: "#f87171", background: "rgba(239,68,68,0.1)", padding: "7px 10px", borderRadius: "6px" }}>⚠️ {error}</div>}

            {fetched && (
              <div style={{ marginTop: "12px", background: "rgba(16,185,129,0.07)", border: "1px solid rgba(16,185,129,0.2)", borderRadius: "10px", padding: "12px" }}>
                <div style={{ fontSize: "11px", fontWeight: 800, color: "#34d399", marginBottom: "10px" }}>
                  ✅ {fetched.carFullName}
                </div>
                <div style={{ display: "flex", flexDirection: "column", gap: "6px" }}>
                  {[
                    { icon: "💰", label: "מחיר יד שנייה",   val: `${(fetched.carPrice||0).toLocaleString()} ₪`,    src: fetched.carPriceSource },
                    { icon: "⛽", label: "צריכת דלק",        val: `${fetched.fuelConsumption} ל׳/100ק"מ`,            src: fetched.fuelConsumptionSource },
                    { icon: "🔋", label: "מחיר בנזין 95",    val: `${fetched.fuelPrice} ₪/ליטר`,                    src: fetched.fuelPriceSource },
                    { icon: "🛡️", label: "ביטוח שנתי",       val: `${(fetched.annualInsurance||0).toLocaleString()} ₪`, src: fetched.annualInsuranceSource },
                    { icon: "🔍", label: "טסט שנתי",          val: `${(fetched.annualTest||0).toLocaleString()} ₪`,  src: fetched.annualTestSource },
                    { icon: "🔧", label: "תחזוקה שנתית",     val: `${(fetched.annualMaintenance||0).toLocaleString()} ₪`, src: fetched.annualMaintenanceNotes },
                    { icon: "🏢", label: `ליסינג חדש ${fetched.leasingModelYear||""}`, val: `${(fetched.leasingMonthly||0).toLocaleString()} ₪/חודש`, src: fetched.leasingSource },
                  ].map(({ icon, label, val, src }) => (
                    <div key={label} style={{ display: "flex", justifyContent: "space-between", alignItems: "baseline", gap: "6px" }}>
                      <div style={{ fontSize: "10px", color: "#94a3b8", flexShrink: 0 }}>{icon} {label}</div>
                      <div style={{ display: "flex", flexDirection: "column", alignItems: "flex-end" }}>
                        <div style={{ fontSize: "12px", fontWeight: 700, color: "#34d399" }}>{val}</div>
                        {src && <div style={{ fontSize: "8px", color: "#4b5563" }}>{src}</div>}
                      </div>
                    </div>
                  ))}
                </div>
                {fetched.notes && (
                  <div style={{ marginTop: "8px", fontSize: "10px", color: "#94a3b8", borderTop: "1px solid rgba(255,255,255,0.06)", paddingTop: "8px" }}>
                    📝 {fetched.notes}
                  </div>
                )}
              </div>
            )}
          </div>

          {/* Params card */}
          <div style={{ background: "#1e293b", borderRadius: "12px", padding: "18px", border: "1px solid #334155" }}>
            <div style={{ fontSize: "12px", fontWeight: 700, color: "#38bdf8", marginBottom: "12px" }}>⚙️ פרמטרים לחישוב</div>
            {FIELDS.map((f, i) => {
              if (f.sec) return (
                <div key={i} style={{ fontSize: "10px", fontWeight: 700, color: "#475569", margin: i === 0 ? "0 0 6px" : "10px 0 6px", borderTop: i === 0 ? "none" : "1px solid #1e293b", paddingTop: i === 0 ? 0 : "8px" }}>
                  {f.sec}
                </div>
              );
              return (
                <div key={f.key} style={{ marginBottom: "8px" }}>
                  <label style={LBL}>
                    {f.label} ({f.unit})
                    {f.fetched && fetched && <span style={{ color: "#34d399", marginRight: "4px" }}> 🌐</span>}
                  </label>
                  <input
                    type="number"
                    style={{ ...INP, borderColor: f.fetched && fetched ? "rgba(52,211,153,0.35)" : "#334155" }}
                    value={params[f.key]}
                    onChange={e => updParam(f.key, e.target.value)}
                  />
                  {f.derived && (
                    <div style={{ fontSize: "10px", color: "#475569", marginTop: "3px", paddingRight: "2px" }}>
                      → {f.derived(params)}
                    </div>
                  )}
                </div>
              );
            })}

            {/* Computed leasing summary */}
            {(() => {
              const rv = calcResidualValue(params.carPrice, car.year, params.currentKm, effectiveAnnualKm(params), 3);
              const ml = calcLeasing(params.carPrice, rv, params.loanInterest, params.loanMonths);
              return (
                <div style={{ background: "#0f172a", borderRadius: "8px", padding: "10px 12px", border: "1px solid #92400e33" }}>
                  <div style={{ fontSize: "9px", color: "#78350f", marginBottom: "6px", fontWeight: 700 }}>🏢 ליסינג שנים 1–3 (מחושב)</div>
                  <div style={{ display: "flex", justifyContent: "space-between", alignItems: "baseline" }}>
                    <span style={{ fontSize: "10px", color: "#64748b" }}>חודשי</span>
                    <span style={{ fontSize: "16px", fontWeight: 800, color: "#fbbf24" }}>{formatILS(ml)}</span>
                  </div>
                  <div style={{ display: "flex", justifyContent: "space-between", marginTop: "3px" }}>
                    <span style={{ fontSize: "10px", color: "#64748b" }}>ערך שיורי משוער</span>
                    <span style={{ fontSize: "11px", fontWeight: 600, color: "#34d399" }}>{formatILS(rv)}</span>
                  </div>
                  {fetched?.leasingMonthly && (
                    <div style={{ marginTop: "6px", borderTop: "1px solid #1e293b", paddingTop: "6px" }}>
                      <div style={{ fontSize: "9px", color: "#818cf8", fontWeight: 700 }}>🏢 ליסינג שנים 4–6 (שוק)</div>
                      <div style={{ display: "flex", justifyContent: "space-between", marginTop: "3px" }}>
                        <span style={{ fontSize: "9px", color: "#64748b" }}>{fetched.leasingModelYear} חדש</span>
                        <span style={{ fontSize: "14px", fontWeight: 800, color: "#a5b4fc" }}>{formatILS(fetched.leasingMonthly)}</span>
                      </div>
                    </div>
                  )}
                </div>
              );
            })()}
          </div>
        </div>

        {/* ── RIGHT: results ── */}
        <div>
          {!results ? (
            <div style={{ display: "flex", flexDirection: "column", alignItems: "center", justifyContent: "center", height: "400px", opacity: 0.3 }}>
              <div style={{ fontSize: "52px", marginBottom: "12px" }}>🔍</div>
              <div style={{ fontSize: "14px" }}>הכנס פרטי רכב ולחץ "חפש ועדכן נתונים"</div>
            </div>
          ) : (
            <div style={{ display: "flex", flexDirection: "column", gap: "14px" }}>

              {params.wfhDaysPerWeek > 0 && (
                <div style={{ background: "rgba(99,102,241,0.1)", border: "1px solid rgba(99,102,241,0.25)", borderRadius: "9px", padding: "9px 14px", fontSize: "12px", color: "#a5b4fc" }}>
                  🏠 <strong>{params.wfhDaysPerWeek} ימי WFH/שבוע</strong> — ק"מ אפקטיבי: <strong>{Math.round(effectiveAnnualKm(params)).toLocaleString()}</strong> ק"מ/שנה | החזר אחזקה מותאם: <strong>{formatILS(params.monthlyReimbursement * (1 - Math.min(params.wfhDaysPerWeek / 5, 1)))}</strong>/חודש
                </div>
              )}

              {[
                {
                  label: "שנים 1–3", s: results.s1, accent: "#3b82f6", isP2: false,
                  financeNote: results.s1.loanAmount === 0
                    ? `✅ רכישה במזומן (${formatILS(results.s1.downPayment)}) — ללא הלוואה`
                    : `הון עצמי: ${formatILS(results.s1.downPayment)} | הלוואה: ${formatILS(results.s1.loanAmount)} | ${params.loanMonths} חודשים @ ${params.loanInterest}%`,
                },
                null,
                {
                  label: "שנים 4–6", s: results.s2, accent: "#8b5cf6", isP2: true,
                  financeNote: results.s2.loanAmount === 0
                    ? `✅ רכישה במזומן מתמורת מכירה (${formatILS(results.s2.downPayment)}) — ללא הלוואה`
                    : `מקדמה (מכירת הרכב): ${formatILS(results.s2.downPayment)} | הלוואה: ${formatILS(results.s2.loanAmount)} | ${params.loanMonths} חודשים @ ${params.loanInterest}%`,
                },
              ].map((item, idx) => {
                // Transition card between periods
                if (item === null) return (
                  <div key="transition" style={{ background: "#1e293b", borderRadius: "12px", padding: "16px 20px", border: "1px solid #334155" }}>
                    <div style={{ display: "flex", alignItems: "center", gap: "10px" }}>
                      <div style={{ fontSize: "22px" }}>🔄</div>
                      <div>
                        <div style={{ fontSize: "13px", fontWeight: 800, color: "#f8fafc", marginBottom: "3px" }}>מעבר בין תקופות — מכירה ורכישה</div>
                        <div style={{ fontSize: "11px", color: "#94a3b8" }}>בסיום שנה 3 מוכרים את הרכב ורוכשים רכב דומה ברמה זהה</div>
                      </div>
                    </div>
                    <div style={{ display: "grid", gridTemplateColumns: "1fr auto 1fr", gap: "12px", marginTop: "14px", alignItems: "center" }}>
                      <div style={{ background: "#0f172a", borderRadius: "8px", padding: "12px", border: "1px solid #334155" }}>
                        <div style={{ fontSize: "10px", color: "#64748b", marginBottom: "4px" }}>🚗 מכירת הרכב</div>
                        <div style={{ fontSize: "18px", fontWeight: 800, color: "#34d399" }}>{formatILS(results.residual1)}</div>
                        <div style={{ fontSize: "9px", color: "#4b5563", marginTop: "3px" }}>
                          {Math.round(params.currentKm + effectiveAnnualKm(params) * 3).toLocaleString()} ק"מ סה"כ
                        </div>
                        <div style={{ fontSize: "9px", color: "#4b5563" }}>
                          {(new Date().getFullYear() - parseInt(car.year || 2019) + 3)} שנות גיל | 13%/שנה + עודף ק"מ
                        </div>
                      </div>
                      <div style={{ fontSize: "20px", textAlign: "center", color: "#475569" }}>→</div>
                      <div style={{ background: "#0f172a", borderRadius: "8px", padding: "12px", border: "1px solid #334155" }}>
                        <div style={{ fontSize: "10px", color: "#64748b", marginBottom: "4px" }}>🚘 רכישת רכב ברמה זהה</div>
                        <div style={{ fontSize: "18px", fontWeight: 800, color: "#60a5fa" }}>{formatILS(params.carPrice)}</div>
                        <div style={{ fontSize: "9px", color: "#4b5563", marginTop: "3px" }}>הלוואה: {formatILS(results.s2.loanAmount)}</div>
                        <div style={{ fontSize: "9px", color: "#818cf8", marginTop: "1px" }}>
                          ליסינג: {fetched?.leasingMonthly ? `${fetched.leasingModelYear} חדש (שוק)` : "לפי נוסחה"}
                        </div>
                      </div>
                    </div>
                  </div>
                );

                const { label, s, accent, financeNote, isP2 } = item;
                return (
                <div key={label} style={{ background: "#1e293b", borderRadius: "12px", padding: "18px", border: "1px solid #334155" }}>
                  <div style={{ marginBottom: "12px" }}>
                    <div style={{ fontSize: "14px", fontWeight: 800, color: accent, marginBottom: "4px" }}>📅 {label}</div>
                    <div style={{ fontSize: "10px", color: "#475569", background: "#0f172a", borderRadius: "6px", padding: "6px 10px", display: "inline-block" }}>
                      {financeNote}
                    </div>
                  </div>

                  <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: "12px", marginBottom: "12px" }}>
                    {/* Own */}
                    <div style={{ background: "#0f172a", borderRadius: "9px", padding: "14px", border: `1px solid ${accent}33` }}>
                      <div style={{ fontSize: "11px", color: "#94a3b8", marginBottom: "9px", fontWeight: 700 }}>🚘 רכב פרטי – חודשי</div>
                      {[
                        { l: "הלוואה", v: s.monthlyLoan, c: "#60a5fa" },
                        { l: "דלק", v: s.monthlyFuel, c: "#34d399" },
                        { l: "תחזוקה", v: s.monthlyMaint, c: "#fbbf24" },
                        { l: "ביטוח", v: s.monthlyInsurance, c: "#f87171" },
                        { l: "טסט", v: s.monthlyTest, c: "#a78bfa" },
                        { l: "ימי עבודה אבודים", v: s.monthlyLostWork, c: "#fb923c" },
                        { l: "החזר אחזקה ✓", v: -s.monthlyReimb, c: "#4ade80", neg: true },
                      ].map(({ l, v, c, neg }) => {
                        const w = Math.min((Math.abs(v) / (s.monthlyLoan || 1)) * 100, 100);
                        return (
                          <div key={l} style={{ display: "flex", alignItems: "center", gap: "5px", marginBottom: "5px" }}>
                            <div style={{ width: "82px", fontSize: "10px", color: "#64748b", flexShrink: 0 }}>{l}</div>
                            <div style={{ flex: 1, height: "12px", background: "#1e293b", borderRadius: "3px", overflow: "hidden" }}>
                              <div style={{ width: w + "%", height: "100%", background: c, opacity: 0.8, borderRadius: "3px" }} />
                            </div>
                            <div style={{ width: "62px", fontSize: "10px", fontWeight: 600, color: neg ? "#4ade80" : c, textAlign: "left", direction: "ltr" }}>
                              {neg ? "−" : ""}{Math.round(Math.abs(v)).toLocaleString()} ₪
                            </div>
                          </div>
                        );
                      })}
                      <div style={{ borderTop: "1px solid #334155", marginTop: "8px", paddingTop: "8px" }}>
                        <div style={{ display: "flex", justifyContent: "space-between", marginBottom: "4px" }}>
                          <span style={{ fontSize: "11px", color: "#94a3b8" }}>עלות חודשית</span>
                          <span style={{ fontSize: "17px", fontWeight: 800, color: accent }}>{formatILS(s.monthlyOwn)}</span>
                        </div>
                        <div style={{ display: "flex", justifyContent: "space-between" }}>
                          <span style={{ fontSize: "10px", color: "#64748b" }}>עלות שנתית (× 12)</span>
                          <span style={{ fontSize: "13px", fontWeight: 600, color: "#94a3b8" }}>{formatILS(s.monthlyOwn * 12)}</span>
                        </div>
                      </div>
                    </div>

                    {/* Leasing */}
                    <div style={{ background: "#0f172a", borderRadius: "9px", padding: "14px", border: "1px solid #92400e44" }}>
                      <div style={{ fontSize: "11px", color: "#94a3b8", marginBottom: "9px", fontWeight: 700 }}>
                        🏢 {item.isP2 ? "ליסינג – רכב חדש שווה-רמה" : "ליסינג – רכב זהה"}
                      </div>
                      <div style={{ textAlign: "center", marginBottom: "8px" }}>
                        <div style={{ fontSize: "34px", fontWeight: 900, color: "#fbbf24" }}>{formatILS(s.monthlyLease)}</div>
                        <div style={{ fontSize: "9px", color: "#78350f", marginTop: "2px" }}>
                          {item.isP2 && fetched?.leasingMonthly
                            ? `מחיר שוק — ${fetched.leasingModelYear} חדש`
                            : `מחושב לפי ${formatILS(s.carPrice)}`}
                        </div>
                      </div>
                      <div style={{ borderTop: "1px solid #1e293b", paddingTop: "8px" }}>
                        <div style={{ display: "flex", justifyContent: "space-between", marginBottom: "3px" }}>
                          <span style={{ fontSize: "10px", color: "#64748b" }}>עלות שנתית (× 12)</span>
                          <span style={{ fontSize: "12px", fontWeight: 600, color: "#94a3b8" }}>{formatILS(s.monthlyLease * 12)}</span>
                        </div>
                        {item.isP2 && fetched?.leasingSource && (
                          <div style={{ fontSize: "8px", color: "#4b5563", marginTop: "4px" }}>{fetched.leasingSource}</div>
                        )}
                        <div style={{ marginTop: "6px", fontSize: "10px", color: "#64748b" }}>
                          <div>✅ תחזוקה ותיקונים כלולים</div>
                          <div style={{ marginTop: "2px" }}>❌ הרכב אינו שלך בסוף</div>
                        </div>
                      </div>
                    </div>
                  </div>

                  {/* 3-year */}
                  <div style={{ background: "#0f172a", borderRadius: "9px", padding: "12px", display: "grid", gridTemplateColumns: "repeat(4,1fr)", gap: "8px", marginBottom: "10px" }}>
                    {[
                      { t: "עלות שנתית (× 12)", v: formatILS(s.monthlyOwn * 12), c: accent, sub: "רכב פרטי" },
                      { t: "ערך שיורי (גיל+ק\"מ)", v: `−${formatILS(s.residualValue)}`, c: "#4ade80", sub: "בסוף תקופה" },
                      { t: "עלות נטו (3 שנים)", v: formatILS(s.net3Own), c: s.net3Own < s.total3Lease ? "#4ade80" : "#f87171", sub: "כולל מקדמה" },
                      { t: "ליסינג (3 שנים)", v: formatILS(s.total3Lease), c: "#fbbf24", sub: `${formatILS(s.monthlyLease)}/חודש` },
                    ].map(({ t, v, c, sub }) => (
                      <div key={t} style={{ textAlign: "center" }}>
                        <div style={{ fontSize: "9px", color: "#64748b", marginBottom: "3px" }}>{t}</div>
                        <div style={{ fontSize: "14px", fontWeight: 800, color: c }}>{v}</div>
                        <div style={{ fontSize: "9px", color: "#475569", marginTop: "2px" }}>{sub}</div>
                      </div>
                    ))}
                  </div>

                  <div style={{ background: s.saving3 > 0 ? "rgba(16,185,129,0.1)" : "rgba(239,68,68,0.1)", border: `1px solid ${s.saving3 > 0 ? "rgba(16,185,129,0.25)" : "rgba(239,68,68,0.25)"}`, borderRadius: "7px", padding: "9px 14px", display: "flex", justifyContent: "space-between", alignItems: "center" }}>
                    <span style={{ fontSize: "12px", fontWeight: 600 }}>{s.saving3 > 0 ? "✅ חיסכון ברכב פרטי" : "⚠️ ליסינג זול יותר"} בתקופה זו</span>
                    <span style={{ fontSize: "20px", fontWeight: 900, color: s.saving3 > 0 ? "#34d399" : "#f87171" }}>{formatILS(Math.abs(s.saving3))}</span>
                  </div>
                </div>
                );
              })}

              {/* Verdict */}
              <div style={{
                background: results.totalSaving > 0 ? "linear-gradient(135deg,#064e3b,#065f46)" : "linear-gradient(135deg,#7f1d1d,#991b1b)",
                borderRadius: "12px", padding: "24px", textAlign: "center",
                border: `1px solid ${results.totalSaving > 0 ? "#059669" : "#dc2626"}`,
              }}>
                <div style={{ fontSize: "13px", opacity: 0.7, marginBottom: "5px" }}>
                  {results.totalSaving > 0 ? "🏆 מסקנה: רכב פרטי כדאי יותר" : "📊 מסקנה: ליסינג כדאי יותר"} — על פני 6 שנים
                </div>
                <div style={{ fontSize: "48px", fontWeight: 900, color: results.totalSaving > 0 ? "#34d399" : "#f87171", lineHeight: 1.1 }}>
                  {formatILS(Math.abs(results.totalSaving))}
                </div>
                <div style={{ fontSize: "13px", opacity: 0.7, marginTop: "6px" }}>
                  {results.totalSaving > 0 ? "חיסכון כולל ברכב פרטי" : "יקר יותר ברכב פרטי"}
                  {fetched ? ` | ${fetched.carFullName || `${car.manufacturer} ${car.model} ${car.year}`}` : ""}
                </div>
                <div style={{ marginTop: "12px", display: "flex", justifyContent: "center", gap: "20px", fontSize: "11px", opacity: 0.65, flexWrap: "wrap" }}>
                  <span>⛽ {params.fuelConsumption} ל׳/100ק"מ</span>
                  <span>💰 {params.fuelPrice} ₪/ליטר</span>
                  <span>📍 {Math.round(effectiveAnnualKm(params)).toLocaleString()} ק"מ/שנה</span>
                  {params.wfhDaysPerWeek > 0 && <span>🏠 {params.wfhDaysPerWeek} ימי WFH/שבוע</span>}
                </div>
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
