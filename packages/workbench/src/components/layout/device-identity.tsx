import { useEffect, useRef, useState, type CSSProperties } from "react";
import { Camera, UserRound } from "lucide-react";
import { toast } from "sonner";
import { useDeviceProfile } from "@workbench/components/canvas/team-canvas";
import { storage } from "@workbench/services/storage/runtime";

async function avatarThumbnail(file: File) {
    const bitmap = await createImageBitmap(file);
    try {
        const canvas = document.createElement("canvas");
        canvas.width = canvas.height = 128;
        const context = canvas.getContext("2d");
        if (!context) throw new Error("无法处理图片");
        const side = Math.min(bitmap.width, bitmap.height);
        context.imageSmoothingQuality = "high";
        context.drawImage(bitmap, (bitmap.width - side) / 2, (bitmap.height - side) / 2, side, side, 0, 0, canvas.width, canvas.height);
        return canvas.toDataURL("image/webp", 0.9);
    } finally {
        bitmap.close();
    }
}

export function DeviceIdentity({ style }: { style?: CSSProperties }) {
    const profile = useDeviceProfile();
    return <span className="ml-1 inline-flex items-center text-xs font-medium" style={style}>
        {profile ? <AvatarPicker key={profile.owner} owner={profile.owner} name={profile.name} /> :
            <span className="grid size-7 place-items-center opacity-60" title="尚未获取管理台备注"><UserRound className="size-4" /></span>}
    </span>;
}

function AvatarPicker({ owner, name }: { owner: string; name: string }) {
    const input = useRef<HTMLInputElement>(null);
    const [photo, setPhoto] = useState<string>();
    const [saving, setSaving] = useState(false);
    const key = "canvas75.avatar." + owner;
    useEffect(() => {
        let active = true;
        const refresh = async () => {
            const image = await storage.preferences.getItem<string>(key).catch(() => null);
            if (active) setPhoto(typeof image === "string" && image.startsWith("data:image/") ? image : undefined);
        };
        const channel = typeof BroadcastChannel === "function" ? new BroadcastChannel(key) : undefined;
        if (channel) channel.onmessage = refresh;
        void refresh();
        return () => { active = false; channel?.close(); };
    }, [key]);

    async function upload(file: File) {
        setSaving(true);
        try {
            const image = await avatarThumbnail(file).catch(() => undefined);
            if (!image) return void toast.error("无法读取图片，请选择有效的图片文件。");
            await storage.preferences.setItem(key, image);
            setPhoto(image);
            if (typeof BroadcastChannel === "function") {
                const channel = new BroadcastChannel(key);
                channel.postMessage("changed");
                channel.close();
            }
        } catch {
            toast.error("头像保存失败，请检查本机浏览器的存储空间。");
        } finally {
            setSaving(false);
        }
    }

    return <>
        <button type="button" className="group inline-flex h-8 cursor-pointer items-center gap-1.5 rounded-full pl-0.5 pr-2 transition-colors hover:bg-black/5 focus-visible:ring-2 focus-visible:ring-ring disabled:cursor-wait dark:hover:bg-white/10"
            disabled={saving} onClick={() => input.current?.click()} aria-label={name + "，更换头像"} title={name + " · 点击更换头像"}>
            <span className="relative grid size-6 shrink-0 place-items-center overflow-hidden rounded-full bg-primary font-semibold text-primary-foreground">
                {photo ? <img className="absolute inset-0 size-full object-cover" src={photo} alt="" draggable={false} /> : Array.from(name)[0]?.toUpperCase()}
                <span className="absolute inset-0 grid place-items-center bg-black/60 text-white opacity-0 transition-opacity group-hover:opacity-100 group-focus-visible:opacity-100">
                    <Camera className="size-3.5" aria-hidden />
                </span>
            </span>
            <span dir="auto" className="max-w-16 truncate lg:max-w-28">{name}</span>
        </button>
        <input hidden type="file" accept="image/*" ref={input} aria-label="选择头像图片" onChange={event => {
            const file = event.currentTarget.files?.[0];
            event.currentTarget.value = "";
            if (file) void upload(file);
        }} />
    </>;
}
