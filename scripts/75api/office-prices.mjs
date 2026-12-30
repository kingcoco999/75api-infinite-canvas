// 75API视频模型实测.xlsx · 逐项记录, successful samples only, 2026-12-30.
// USD billing units, stored as millionths. Seconds refer to the requested duration.
// The workbook used 16:9 without audio. No inference across resolutions or model IDs.
const measured = [
    ["happywan","720p","second",280000,5],
    ["minimax_h3","720p","second",50000,6],
    ["grok-imagine-video-1.5-preview","720p","call",950000,5],
    ["minimax_h3_内置提示词优化","720p","second",55000,6],
    ["muse-video","720p","second",60000,5],
    ["sd-2.0-900","720p","call",1900000,5],
    ["sd-2.0-900-特价","720p","second",70000,5],
    ["sd-2.0-903","720p","call",2000000,5],
    ["sd-2.0-903-480p","480p","call",1700000,5],
    ["sd-2.0-933","720p","call",3500000,5],
    ["sd-2.5-720p","720p","call",450000,5],
    ["sd-2.5-特价","720p","call",6500000,5],
    ["seedance-2.0-480p-满参","480p","second",280000,5],
    ["seedance-2.0-720p-1","720p","second",390000,5],
    ["seedance-2.0-933-480p","480p","second",350000,5],
    ["seedance-2.0-933-720p","720p","second",550000,5],
    ["seedance-2.0-fast-480p-满参","480p","second",150000,5],
    ["seedance-2.0-fast-720p","720p","second",270000,5],
    ["seedance-2.5-480p-满参","480p","second",380000,5],
    ["seedance-2.5-480p-无视频参考","480p","second",340000,5],
];
export function priceDefaults() {
    return Object.fromEntries(measured.map(([name, resolution, unit, price, sampleSeconds]) =>
        [name + "|" + resolution, { resolution, unit, price, sampleSeconds, source: "sample", enabled: true }]));
}
export function publicRates(rates) {
    return Object.fromEntries(Object.entries(rates).map(([model, rate]) =>
        [model, { ...rate, price: rate.price == null ? null : rate.price / 1_000_000 }]));
}
export const sampleRates = publicRates(priceDefaults());

export function findRate(rates, model, resolution = "") {
    const key = model + "|" + String(resolution || "").toLowerCase();
    if (Object.hasOwn(rates, key)) return rates[key];
    return Object.hasOwn(rates, model) ? rates[model] : undefined;
}
export function catalogRates(rates) {
    return Object.entries(rates).map(([key, value]) => ({ ...value, model: key.split("|")[0] }));
}
