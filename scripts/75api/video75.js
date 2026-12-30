// Infinite Canvas 自定义视频调用脚本。创建只发一次，轮询交给画布。
async function main(params) {
    const { model, prompt, images = [], videos = [], audios = [], taskId, options, utils } = params;
    const unpack = raw => raw?.data && !Array.isArray(raw.data) ? raw.data : raw;
    const resultUrl = v => [v.video_url, v.output_url, v.url, v.result_url, v.result?.video_url,
        v.output?.url, v.metadata?.url, v.metadata?.video_url, v.content?.video_url, v.content?.url]
        .find(url => typeof url === 'string' && /^https:\/\//i.test(url));
    const valid = id => /^[a-zA-Z0-9_.:-]{1,200}$/.test(id) && !['.', '..'].includes(id);
    if (taskId) {
        if (!valid(taskId)) throw Error('视频任务编号格式错误');
        const path = '/videos/' + taskId;
        const v = unpack(await utils.http.get(path));
        const status = String(v?.status || v?.state || '').toLowerCase();
        if (!v || v.error || /^(failed|error|rejected|cancelled|canceled|expired|fail)$/.test(status)) {
            return { status:'failed', message:'75API 视频任务失败，请检查参数和平台记录。' };
        }
        const link = resultUrl(v);
        const done = /^(completed|succeeded|success|done|finished|complete)$/.test(status);
        if (link && (done || !status)) return { status:'completed', result:{url:link} };
        if (done) {
            const blob = await utils.http.get(path + '/content', {responseType:'blob'});
            return { status:'completed', result:blob };
        }
        if (!status) throw Error('未收到视频任务状态，请到 75API 核对任务。');
        return {status:'pending'};
    }
    // 后缀写明的画质优先。画布“自动”时长取 6 秒。
    const seconds = (!options.seconds || Number(options.seconds) < 1) ? 6 : Number(options.seconds);
    if (!Number.isInteger(seconds)) throw Error('视频秒数必须是整数');
    const fixed = model.match(/(?:^|-)(480|720|1080)p(?:-|$)/i);
    const quality = fixed?.[1] || String(options.resolution || '').match(/^([0-9]{3,4})p?$/)?.[1] || '720';
    const body = {model, prompt, seconds:String(seconds), resolution:quality+'p',
        aspect_ratio: options.ratio && options.ratio !== 'auto' ? options.ratio : '16:9',
        audio: options.generateAudio !== false && options.generateAudio !== 'false'};
    if (/^seedance-2\.5-480p-无视频参考$/.test(model) && videos.length) throw Error('当前版本不接受视频参考');
    if (/^seedance-/.test(model)) {
        const refs = [];
        for (const [name,list] of [['image',images], ['video',videos], ['audio',audios]]) {
            list.forEach((_,i) => {
                const tag = '@'+name+(i+1);
                if (!new RegExp(tag+'(?![0-9])','i').test(prompt)) refs.push(tag);
            });
        }
        if (refs.length) body.prompt = prompt + '\n参考素材：' + refs.join(' ');
    }
    for (const [name,list] of [['images',images],['videos',videos],['audios',audios]]) {
        if (list.length) body[name] = await Promise.all(list.map(src=>utils.toDataUrl(src)));
    }
    const raw = await utils.http.post('/videos', body);
    const v = unpack(raw);
    const id = v?.id || v?.task_id || raw?.id || raw?.task_id;
    if (id && valid(String(id))) return {id:String(id)};
    if (v && resultUrl(v)) return {url:resultUrl(v)};
    throw Error('75API 未返回任务编号，请先核对平台记录，避免重复提交。');
}
