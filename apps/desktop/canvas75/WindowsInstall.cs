using System;
using System.IO;
using System.Text;
using System.Text.RegularExpressions;
using Microsoft.Win32;
using System.Diagnostics;
using System.Windows.Forms;
using System.Collections.Generic;

internal static class WindowsInstall {
    static readonly string Local = Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData);
    internal static readonly string DefaultRoot = PreferredRoot();
    static string PreferredRoot() {
        try {
            var disk=new DriveInfo("D");
            if(disk.DriveType==DriveType.Fixed && disk.IsReady)return @"D:\Canvas";
        } catch(IOException){} catch(UnauthorizedAccessException){}
        return Path.Combine(Local,"Programs","Canvas");
    }
    internal static string Root { get; private set; }
    internal const string Manager = "Canvas75Manager.exe";
    const string ProductKey = @"Software\Microsoft\Windows\CurrentVersion\Uninstall\Canvas75Desktop";
    static readonly string Programs = Environment.GetFolderPath(Environment.SpecialFolder.Programs);
    static readonly string Desktop = Environment.GetFolderPath(Environment.SpecialFolder.DesktopDirectory);
    static string Marker {get{return Path.Combine(Root, "active.txt");}}
    static string Tool {get{return Path.Combine(Root, Manager);}}
    static bool Same(string left, string right) { return String.Equals(left, right, StringComparison.OrdinalIgnoreCase); }
    static WindowsInstall() {
        using(var key=Registry.CurrentUser.OpenSubKey(ProductKey)) {
            var saved=key==null ? null : key.GetValue("InstallLocation") as string;
            var legacy=Path.Combine(Local,"Programs","Canvas75");
            Root=!String.IsNullOrWhiteSpace(saved) ? Normalize(saved) :
                File.Exists(Path.Combine(legacy,"active.txt")) ? legacy : DefaultRoot;
        }
    }
    internal static string Normalize(string input) {
        var path=input.Trim().Trim('"').Replace('/','\\');
        if(!Regex.IsMatch(path,@"^[a-zA-Z]:\\") || path.IndexOf(':',2)>=0)
            throw new IOException(@"请输入本机完整路径，例如 D:\Canvas。");
        foreach(var part in path.Substring(3).Split('\\')) {
            if(part.IndexOfAny(Path.GetInvalidFileNameChars())>=0 || part.EndsWith(".") || part.EndsWith(" "))
                throw new IOException("文件夹名称无效，请重新选择。");
        }
        path=Path.GetFullPath(path).TrimEnd('\\');
        if(path.Length==2) path=path+@"\Canvas";
        foreach(string data in new[]{"Canvas75Desktop","Canvas75-Team","Canvas75-Cloud"}) {
            var reserved=Path.Combine(Local,data);
            if(Same(path,reserved) || path.StartsWith(reserved+"\\",StringComparison.OrdinalIgnoreCase))
                throw new IOException("请选择数据目录以外的安装位置。");
        }
        return path;
    }
    static void CheckDirectory(string dir) {
        for(var parent=new DirectoryInfo(dir);parent!=null;parent=parent.Parent) {
            if(File.Exists(parent.FullName)) throw new IOException("所选位置是文件，请选择文件夹。");
            if(parent.Exists && (parent.Attributes & FileAttributes.ReparsePoint)!=0)
                throw new IOException("安装路径包含目录链接，请选择实际文件夹。");
            if(Regex.IsMatch(parent.Name,"^app-[a-f0-9]{32}$",RegexOptions.IgnoreCase))
                throw new IOException("请勿将程序安装到旧版本的程序子目录。");
        }
    }
    internal static void SelectRoot(string path) {
        string target=Normalize(path);
        CheckDirectory(target);
        if(Directory.Exists(target) && Directory.GetFileSystemEntries(target).Length>0) {
            var marker=Path.Combine(target,"active.txt");
            var manager=Path.Combine(target,Manager);
            if(!File.Exists(marker) || !File.Exists(manager) ||
                ((File.GetAttributes(marker)|File.GetAttributes(manager)) & FileAttributes.ReparsePoint)!=0)
                throw new IOException("此目录已有其他文件，请选择空目录或原 Canvas 75 安装目录。");
            string name=File.ReadAllText(marker).Trim();
            if(!Regex.IsMatch(name,"^app-[a-f0-9]{32}$") || !IsVersion(target,Path.Combine(target,name)) ||
                VersionOf(Path.Combine(target,name))==null)
                throw new IOException("未能确认此目录中的旧版本，请选择空目录。");
            if(Busy(Path.Combine(target,name))) throw new IOException("请先保存作品并从托盘退出 Canvas 75。");
        }
        Root=target;
    }
    internal static bool ValidFolder(string folder) {
        return IsVersion(Root,folder);
    }
    static bool IsVersion(string root,string folder) {
        string full=Path.GetFullPath(folder);
        if(!Same(Path.GetDirectoryName(full),root) || !Regex.IsMatch(Path.GetFileName(full), "^app-[a-f0-9]{32}$")) return false;
        CheckDirectory(root);
        if(!Directory.Exists(full) || (File.GetAttributes(full)&FileAttributes.ReparsePoint)!=0) return false;
        return true;
    }
    internal static string VersionOf(string folder) {
        if(!File.Exists(Path.Combine(folder, "Canvas75.exe")) || !File.Exists(Path.Combine(folder, @"resources\app\cli\dist\ui\index.html"))) return null;
        var pkg=Path.Combine(folder,@"resources\app\package.json");
        if(!File.Exists(pkg))return null;
        var text=File.ReadAllText(pkg);
        if(!Regex.IsMatch(text, @"""name""\s*:\s*""canvas75""") || !Regex.IsMatch(text, @"""productName""\s*:\s*""Canvas 75""")) return null;
        var result=Regex.Match(text, @"""version""\s*:\s*""([0-9]+\.[0-9]+\.[0-9]+)""");
        return result.Success?result.Groups[1].Value:null;
    }
    internal static string Active() {
        if(!File.Exists(Marker))return null;
        string name=File.ReadAllText(Marker).Trim();
        if(!Regex.IsMatch(name,"^app-[a-f0-9]{32}$"))return null;
        string folder=Path.Combine(Root,name);
        return ValidFolder(folder)?folder:null;
    }
    internal static void Shortcut(string where,string name,string exe,string description,string icon) {
        dynamic shell = Activator.CreateInstance(Type.GetTypeFromProgID("WScript.Shell"));
        dynamic link = shell.CreateShortcut(Path.Combine(where,name+".lnk"));
        link.TargetPath=exe; link.WorkingDirectory=Path.GetDirectoryName(exe); link.Description=description;
        link.IconLocation=(File.Exists(icon)?icon:exe)+",0"; link.Save();
    }
    internal static void SetActive(string folder) {
        string version=VersionOf(folder);
        if(!ValidFolder(folder)||version==null||!File.Exists(Tool))throw new IOException("安装目录无效。");
        string exe=Path.Combine(folder,"Canvas75.exe");
        string icon=Path.Combine(folder,@"resources\app\canvas.ico");
        Shortcut(Desktop,"Canvas 75",exe,"Canvas 75 无限画布",icon);
        Shortcut(Programs,"Canvas 75",exe,"Canvas 75 无限画布",icon);
        Shortcut(Programs,"Canvas 75 版本管理",Tool,"版本回退、清理及卸载",icon);
        using(var key=Registry.CurrentUser.CreateSubKey(ProductKey)){
            key.SetValue("DisplayName","Canvas 75 无限画布");
            key.SetValue("DisplayIcon",exe+",0");
            key.SetValue("Publisher","Canvas 75 团队");
            key.SetValue("DisplayVersion",version);
            key.SetValue("InstallLocation",Root);
            key.SetValue("UninstallString","\""+Tool+"\" --uninstall");
            key.SetValue("ModifyPath","\""+Tool+"\"");
            key.SetValue("NoRepair",1,RegistryValueKind.DWord);
        }
        var temporary=Marker+"."+Guid.NewGuid().ToString("N");
        File.WriteAllText(temporary,Path.GetFileName(folder),Encoding.ASCII);
        if(File.Exists(Marker)) File.Replace(temporary,Marker,null);
        else File.Move(temporary,Marker);
    }
    internal static void ActivateInstalled(string folder) {
        if(!ValidFolder(folder)||VersionOf(folder)==null)throw new IOException("无法验证安装文件。");
        var previous=Active();
        var temporary=Tool+"."+Guid.NewGuid().ToString("N");
        File.Copy(Path.Combine(folder,Manager),temporary,false);
        if(File.Exists(Tool)) File.Replace(temporary,Tool,null);
        else File.Move(temporary,Tool);
        try { SetActive(folder); }
        catch { if(previous!=null)SetActive(previous);throw; }
    }
    internal static void RestoreRoot(string root) { Root=root; }
    static void RemoveLink(string location,string name) {
        string link=Path.Combine(location,name+".lnk");
        if(!File.Exists(link))return;
        dynamic shell = Activator.CreateInstance(Type.GetTypeFromProgID("WScript.Shell"));
        string target=shell.CreateShortcut(link).TargetPath;
        if(String.IsNullOrEmpty(target))return;
        if(Same(target,Tool) || (Same(Path.GetFileName(target),"Canvas75.exe") && Same(Path.GetDirectoryName(Path.GetDirectoryName(target)),Root))) File.Delete(link);
    }
    internal static void ConfirmInstalledRoot() {
        CheckDirectory(Root);
        var active=Active();
        if(active==null || VersionOf(active)==null || !File.Exists(Tool) ||
            ((File.GetAttributes(Marker)|File.GetAttributes(Tool)) & FileAttributes.ReparsePoint)!=0)
            throw new IOException("无法确认安装位置，已停止卸载。");
    }
    internal static void Unregister() {
        CheckDirectory(Root);
        RemoveLink(Programs,"Canvas 75");
        RemoveLink(Desktop,"Canvas 75");
        RemoveLink(Programs,"Canvas 75 版本管理");
        Registry.CurrentUser.DeleteSubKeyTree(ProductKey,false);
        File.Delete(Marker);
        File.Delete(Tool);
        if(Directory.Exists(Root)&&Directory.GetFileSystemEntries(Root).Length==0)Directory.Delete(Root,false);
    }
    internal static bool Busy(string folder) {
        var target=Path.Combine(folder,"Canvas75.exe");
        foreach(var proc in Process.GetProcessesByName("Canvas75")){
            using(proc){
                try {if(Same(proc.MainModule.FileName,target))return true;}
                catch(InvalidOperationException){} catch(System.ComponentModel.Win32Exception){}
            }
        }
        try { using(var f=File.Open(target,FileMode.Open,FileAccess.Read,FileShare.None)){} }
        catch(IOException){return true;}
        return false;
    }
    // Never traverse reparse points. Preserve files added by the user after installation.
    static void Visit(string folder,List<string> files,List<string> dirs) {
        foreach(string entry in Directory.GetFileSystemEntries(folder)) {
            var attr=File.GetAttributes(entry);
            if((attr & FileAttributes.ReparsePoint)!=0)throw new IOException("程序目录存在链接，已停止清理。");
            if((attr & FileAttributes.Directory)!=0){Visit(entry,files,dirs);dirs.Add(entry);}
            else files.Add(entry);
        }
    }
    internal static void RemoveVersion(string folder,bool uninstall) {
        string full=Path.GetFullPath(folder);
        if(!ValidFolder(full)||VersionOf(full)==null||(!uninstall&&Same(full,Active())))throw new IOException("无法确认要清理的版本。");
        if(Busy(full))throw new IOException("请先退出正在运行的桌面版。");
        var files=new List<string>();var dirs=new List<string>();
        Visit(full,files,dirs);
        string manifest=Path.Combine(full,"program-files.txt");
        var inventory=new HashSet<string>(StringComparer.OrdinalIgnoreCase);
        if(File.Exists(manifest)){
            foreach(string item in File.ReadAllLines(manifest)) inventory.Add(item.Replace('/','\\'));
            inventory.Add("program-files.txt");
        } else {
            // Earlier installers have no inventory. Only remove known runtime paths.
            foreach(string item in new[]{"Canvas75.exe","chrome_100_percent.pak","chrome_200_percent.pak","d3dcompiler_47.dll","dxcompiler.dll","dxil.dll","ffmpeg.dll","icudtl.dat","libEGL.dll","libGLESv2.dll","LICENSE","LICENSE-Canvas.txt","LICENSES.chromium.html","resources.pak","snapshot_blob.bin","v8_context_snapshot.bin","vk_swiftshader.dll","vk_swiftshader_icd.json","vulkan-1.dll"})inventory.Add(item);
        }
        bool legacy=!File.Exists(manifest);
        foreach(string entry in files){
            if(!entry.StartsWith(full+Path.DirectorySeparatorChar,StringComparison.OrdinalIgnoreCase))throw new IOException("路径不在程序文件夹内。");
            string name=entry.Substring(full.Length+1);
            if(inventory.Contains(name) || (legacy && (name.StartsWith(@"resources\app\",StringComparison.OrdinalIgnoreCase)||name.StartsWith(@"locales\",StringComparison.OrdinalIgnoreCase))))File.Delete(entry);
        }
        dirs.Add(full);
        foreach(string dir in dirs) if(Directory.GetFileSystemEntries(dir).Length==0)Directory.Delete(dir,false);
    }
}
