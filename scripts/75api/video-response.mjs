// Map 75API's authenticated /content URL to the Canvas script's authenticated
// blob download branch. This also works for jobs that saved an older script.
export function forCanvas(payload, statusPath) {
    const nested=payload?.data && typeof payload.data==='object' && !Array.isArray(payload.data);
    const job=nested ? payload.data : payload;
    if (!job || job.error || payload.error ||
        !/^\/v1\/videos\/[\w.:-]+$/.test(statusPath) ||
        !/^(completed|succeeded|success|done|finished|complete)$/i.test(job.status || job.state || '')) return payload;
    const first=[job.video_url,job.output_url,job.url,job.result_url,job.result?.video_url,
        job.output?.url,job.metadata?.url,job.metadata?.video_url,job.content?.video_url,job.content?.url]
        .find(link=>typeof link==='string' && /^https:\/\//i.test(link));
    if (!first) return payload;
    let u;
    try { u=new URL(first); } catch { return payload; }
    if (!["https://www.75api.com","https://api.klong.lat"].includes(u.origin) || u.pathname!==statusPath+'/content') return payload;
    // Do not expose either an authenticated resource or a temporary signed URL as a public media asset.
    // The consumer will GET the same job's /content using the gateway and store the bytes locally.
    const receipt={id:job.id,task_id:job.task_id,model:job.model,status:'completed',progress:100,
        completed_at:job.completed_at,created_at:job.created_at};
    return nested ? {...payload,data:receipt} : receipt;
}

export async function readStatus(response, statusPath, observe) {
    const chunks=[];
    let size=0;
    for await(const chunk of response){
        size+=chunk.length;
        if(size>8388608) throw Error('OVERSIZE_VIDEO_STATUS');
        chunks.push(chunk);
    }
    const payload=JSON.parse(Buffer.concat(chunks).toString('utf8'));
    observe?.(payload);
    return forCanvas(payload,statusPath);
}
