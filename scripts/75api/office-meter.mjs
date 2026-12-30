// Prices are integer millionths of a platform dollar. Only parse the known,
// bounded tariff grammar. No code or function names from a vendor are executed.
const finite = n => typeof n === "number" && Number.isFinite(n) && n >= 0;
function money(value, factor) {
    if (!finite(value) || !finite(factor)) throw Error();
    const result = Math.round(value * factor * 1e6);
    if (!Number.isSafeInteger(result) || (value && factor && !result)) throw Error();
    return result;
}
function parseTier(source, factor) {
    let rest = source.trim();
    const eat = re => {
        const match = re.exec(rest);
        if (match) rest = rest.slice(match[0].length).trimStart();
        return match;
    };
    function node(depth = 0) {
        if (depth > 16) throw Error();
        if (eat(/^\(/)) {
            const inner = node(depth+1);
            if (!eat(/^\)/)) throw Error();
            return inner;
        }
        const cond = eat(/^u\("(resolution|video_ref)"\)\s*==\s*"([\w-]+)"\s*\?/) || eat(/^(len)\s*<=\s*(\d+)\s*\?/);
        if (cond) {
            const yes = node(depth+1);
            if (!eat(/^:/)) throw Error();
            return { field:cond[1], value:cond[2], yes, no:node(depth+1) };
        }
        if (!eat(/^tier\("[^"]{1,80}",\s*/)) throw Error();
        const fixed = eat(/^fixed\((\d+(?:\.\d+)?)\)\s*\)/);
        if (fixed) return { unit:eat(/^\*\s*image_count/) ? "image" : "call", price:money(+fixed[1], factor) };
        // The two Klong image groups publish equivalent per-image tariffs in two forms.
        const images = eat(/^u\("image_count"\)\s*\*\s*(\d+(?:\.\d+)?)\s*\)/);
        if (images) return {unit:"image",price:money(+images[1],factor)};
        const terms = {};
        do {
            const t = eat(/^u\("(seconds|requests|video_ref_seconds)"\)\s*\*\s*(\d+(?:\.\d+)?)/) ||
                eat(/^(p|cr|cc1h|cc12h|cc|c|ai|img_cr|img)\s*\*\s*(\d+(?:\.\d+)?)/);
            if (!t || Object.hasOwn(terms,t[1])) throw Error();
            terms[t[1]] = money(+t[2], factor);
        } while (eat(/^\+/));
        if (!eat(/^\)/)) throw Error();
        if (terms.p != null && terms.c != null) return { unit:"tokens", terms, price:terms.p };
        const key = terms.seconds != null ? "seconds" : "requests";
        if (terms[key] == null || Object.keys(terms).some(k=>k!==key && k!=="video_ref_seconds")) throw Error();
        return { unit:key==="seconds" ? "second":"call", price:terms[key], refPrice:terms.video_ref_seconds || 0 };
    }
    const tree = node();
    if (rest) throw Error();
    return tree;
}

export function tariff(row, factor) {
    if (!row || !finite(factor)) return [];
    const make = (value,resolution="") => ({source:"sync", enabled:true, resolution, ...value});
    try {
        if (row.billing_mode === "tiered_expr") {
            const expr = row.billing_expr;
            if (typeof expr !== "string" || !expr.length || expr.length > 8192) return [];
            const tree = parseTier(expr,factor);
            if (tree.field==="len") {
                if (tree.yes.unit!=="tokens" || tree.no.unit!=="tokens") return [];
                return [make({...tree.yes, maxInput:+tree.value, long:tree.no.terms})];
            }
            const choices = row.billing_usage_schema?.resolution?.enum;
            if (expr.includes('u("resolution")') && !choices?.length) return [];
            if (choices && (!Array.isArray(choices) || choices.length>24)) return [];
            return (choices?.length ? choices : [""]).map(resolution=>{
                if (!/^(?:\d{3,4}p|[1-8]k)?$/.test(resolution)) throw Error();
                function pick(video_ref) {
                    let tier=tree;
                    while(tier.field) {
                        if (!["resolution","video_ref"].includes(tier.field)) throw Error();
                        tier = tier.value === (tier.field==="resolution" ? resolution : video_ref) ? tier.yes : tier.no;
                    }
                    return tier;
                }
                const base=pick("without_video"), ref=pick("with_video");
                if (ref.unit!==base.unit) throw Error();
                return make({...base, ...(ref.price!==base.price ? {withVideo:ref.price} : {})},resolution);
            });
        }
        if (row.billing_mode && row.billing_mode !== "ratio") return [];
        if (row.quota_type===0) {
            if (!finite(row.model_ratio) || !finite(row.completion_ratio)) return [];
            const input = row.model_ratio*2;
            const terms={p:money(input,factor),c:money(input*row.completion_ratio,factor)};
            if (finite(row.cache_ratio)) terms.cr=money(input*row.cache_ratio,factor);
            if (finite(row.create_cache_ratio)) terms.cc=money(input*row.create_cache_ratio,factor);
            return [make({unit:"tokens",price:terms.p,terms})];
        }
        const unit=({per_call:"call",per_second:"second",per_image:"image"})[row.price_unit || "per_call"];
        if (!unit || row.quota_type!==1) return [];
        if (row.resolution_price) return Object.entries(row.resolution_price).map(([resolution,price])=>{
            if (!/^(?:\d{3,4}p|[1-8]k)$/.test(resolution)) throw Error();
            return make({unit,price:money(price,factor)},resolution);
        });
        return [make({unit,price:money(row.model_price,factor)})];
    } catch { return []; }
}

// OpenAI totals include cached input, Anthropic reports those tokens separately.
export function tokenCharge(rule,usage) {
    if (rule?.unit!=="tokens" || !usage) return null;
    const input=usage.prompt_tokens ?? usage.input_tokens, output=usage.completion_tokens ?? usage.output_tokens;
    const details=usage.prompt_tokens_details ?? usage.input_tokens_details ?? {};
    const cr=details.cached_tokens ?? usage.cache_read_input_tokens ?? 0;
    const cc1h=usage.cache_creation?.ephemeral_1h_input_tokens ?? 0;
    const cc12h=usage.cache_creation?.ephemeral_12h_input_tokens ?? 0;
    const cc=(usage.cache_creation_input_tokens ?? 0)-cc1h-cc12h;
    const terms=rule.long && input>rule.maxInput ? rule.long : rule.terms;
    const ai=terms.ai!=null ? details.audio_tokens ?? 0 : 0;
    const img=terms.img!=null ? details.image_tokens ?? 0 : 0;
    const img_cr=details.cached_tokens_details?.image_tokens ?? 0;
    if (img && cr && !details.cached_tokens_details) return null;
    const p=input-(usage.cache_read_input_tokens==null ? cr : 0)-ai-img+img_cr;
    let total=0;
    for (const [key,n] of Object.entries({p,c:output,cr:cr-img_cr,cc,cc1h,cc12h,ai,img:img-img_cr,img_cr})) {
        if (!Number.isSafeInteger(n) || n<0 || (n && !finite(terms[key]))) return null;
        if (n) total+=n*terms[key];
    }
    return Number.isSafeInteger(total) ? Math.round(total/1e6) : null;
}

// Read only the ISO BMFF movie header. Never retrieve user-provided URLs.
export function movieSeconds(input) {
    const source=typeof input==="string"?input:input?.url??input?.source;
    const header=typeof source==="string" && /^data:[^,]{0,128};base64,/i.exec(source);
    if (!header) return null;
    const data=Buffer.from(source.slice(header[0].length),"base64");
    function scan(start,end,inside) {
        for(let i=start;i+8<=end;) {
            let size=data.readUInt32BE(i), offset=i+8;
            const type=data.toString("ascii",i+4,i+8);
            if (size===1 && offset+8<=end) {size=Number(data.readBigUInt64BE(offset));offset+=8;}
            if (!size) size=end-i;
            if (!Number.isSafeInteger(size)||i+size<offset||i+size>end) return null;
            if (type==="moov"&&!inside) return scan(offset,i+size,true);
            if (type==="mvhd" && inside) {
                const v=data[offset];
                if (v!==0 && v!==1) return null;
                const t=offset+(v ? 20:12);
                if (t+(v ? 12:8)>i+size) return null;
                const duration=v?Number(data.readBigUInt64BE(t+4)):data.readUInt32BE(t+4);
                const secs=duration/data.readUInt32BE(t);
                return secs>0 && secs<=86400 ? secs : null;
            }
            i+=size;
        }
        return null;
    }
    return scan(0,data.length,false);
}
export function referenceUsage(body, rule) {
    const clips=[body.videos,body.reference_videos,body.video,body.reference_video,body.video_url,
        ...(Array.isArray(body.references)?body.references.filter(x=>/video/i.test(x?.type)):[])].flat().filter(Boolean);
    let refSeconds=0;
    if (rule?.refPrice) for (const clip of clips) {
        const seconds=movieSeconds(clip);
        if (seconds==null) {refSeconds=null;break;}
        refSeconds+=seconds;
    }
    return { hasVideo:clips.length>0, refSeconds };
}
