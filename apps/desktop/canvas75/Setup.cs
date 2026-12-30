using System;
using System.IO;
using System.IO.Compression;
using System.Diagnostics;
using System.Net;
using System.Net.NetworkInformation;
using System.Drawing;
using System.Reflection;
using System.Windows.Forms;
using System.Threading.Tasks;

[assembly: AssemblyTitle("Canvas 75 桌面安装程序")]
[assembly: AssemblyProduct("Canvas 75")]

partial class Setup : Form {
    readonly bool autoUpdate;
    readonly string previousRoot;
    readonly long requiredBytes;
    bool busy;
    static string VersionLabel {get{return "v"+Application.ProductVersion;}}
    static long UnpackedSize(ZipArchive zip) {
        long bytes=0;
        foreach(var item in zip.Entries)bytes+=item.Length;
        if(bytes==0)throw new InvalidDataException("安装包内容不完整。");
        return bytes;
    }
    Setup(bool update) {
        autoUpdate=update;
        previousRoot=WindowsInstall.Root;
        using(var data=Assembly.GetExecutingAssembly().GetManifestResourceStream("app.zip"))
        using(var zip=new ZipArchive(data,ZipArchiveMode.Read))requiredBytes=UnpackedSize(zip);
        LayoutInstaller();
        SetPath(update ? previousRoot : WindowsInstall.DefaultRoot);
    }
    void SetPath(string path) {
        location.Text=path;
        location.Select(path.Length,0);
        location.ScrollToCaret();
    }
    void ChooseFolder() {
        using(var picker=new FolderBrowserDialog()){
            picker.Description="选择安装位置。程序会放入 Canvas 文件夹。";
            string dir=previousRoot;
            try {
                dir=WindowsInstall.Normalize(location.Text);
                if(!Directory.Exists(dir))dir=Path.GetDirectoryName(dir);
            } catch(ArgumentException){} catch(IOException){}
            if(Directory.Exists(dir))picker.SelectedPath=dir;
            if(picker.ShowDialog(this)!=DialogResult.OK)return;
            string selected=picker.SelectedPath;
            if(!String.Equals(Path.GetFileName(selected),"Canvas",StringComparison.OrdinalIgnoreCase)
                && !File.Exists(Path.Combine(selected,WindowsInstall.Manager)))selected=Path.Combine(selected,"Canvas");
            SetPath(selected);
        }
    }
    void UpdateSpace(){
        detail.ForeColor=Muted;
        detail.Text="程序大小约 "+Math.Ceiling(requiredBytes/1048576d)+" MB";
        try {
            var drive=new DriveInfo(Path.GetPathRoot(WindowsInstall.Normalize(location.Text)));
            if(drive.DriveType!=DriveType.Network && drive.IsReady) {
                var free=drive.AvailableFreeSpace;
                detail.Text+="    ·    "+drive.Name[0]+" 盘可用 "+(free/1073741824d).ToString("0.0")+" GB";
                if(free<requiredBytes) {detail.Text+="，空间不足";detail.ForeColor=Color.Firebrick;}
            }
        } catch(Exception) { /* Allow partial input. The final path is checked on install. */ }
    }
    void SetBusy(bool value){
        busy=value;
        reset.Visible=browse.Visible=location.Visible=!busy;
        close.Enabled=start.Enabled=!busy;
        start.Text=busy?"正在安装…":"重试安装";
        Invalidate();
    }
    static void Extract(string path, Action<int> report=null) {
        if(Directory.Exists(path)) throw new IOException("目标文件夹已存在，请选择新文件夹。");
        string prefix=Path.GetFullPath(path)+Path.DirectorySeparatorChar;
        using (var data=Assembly.GetExecutingAssembly().GetManifestResourceStream("app.zip"))
        using (var zip=new ZipArchive(data,ZipArchiveMode.Read)) {
            long done=0, total=UnpackedSize(zip);
            int previous=-1;
            // Validate every destination before creating a directory on the chosen disk.
            foreach(var item in zip.Entries) {
                var dest=Path.GetFullPath(Path.Combine(prefix,item.FullName));
                if(dest!=Path.GetFullPath(path) && !dest.StartsWith(prefix,StringComparison.OrdinalIgnoreCase))
                    throw new InvalidDataException();
            }
            Directory.CreateDirectory(path);
            foreach(var item in zip.Entries) {
                var file=Path.GetFullPath(Path.Combine(prefix,item.FullName));
                if (file==prefix || file==Path.GetFullPath(path)) continue;
                if (item.Name.Length==0 || item.FullName.EndsWith("/")) { Directory.CreateDirectory(file); continue; }
                Directory.CreateDirectory(Path.GetDirectoryName(file));
                item.ExtractToFile(file);
                done+=item.Length;
                int percent=(int)(done*100/total);
                if(report!=null && percent!=previous){ previous=percent;report(percent); }
            }
        }
        if(!File.Exists(Path.Combine(path,"Canvas75.exe")) || !File.Exists(Path.Combine(path,@"resources\app\cli\dist\ui\index.html"))) throw new InvalidDataException();
    }
    async void StartInstall() {
        if(busy)return;
        try {
            var target=WindowsInstall.Normalize(location.Text);
            SetPath(target);
            var drive=new DriveInfo(Path.GetPathRoot(target));
            if(drive.DriveType==DriveType.Network || !drive.IsReady)
                throw new IOException("请选择可用的本机磁盘。");
            if(drive.AvailableFreeSpace<requiredBytes)throw new IOException("磁盘剩余空间不足，请选择其他位置。");
            var active=WindowsInstall.Active();
            if(active!=null && WindowsInstall.Busy(active))throw new IOException("请先保存作品并从托盘退出 Canvas 75，再重试。");
            foreach(var endpoint in IPGlobalProperties.GetIPGlobalProperties().GetActiveTcpListeners())
                if(endpoint.Port==17571 && IPAddress.IsLoopback(endpoint.Address))
                    throw new IOException("桌面版仍在运行，请先保存作品并从托盘退出，再重试。");
            WindowsInstall.SelectRoot(target);
            stage=autoUpdate?"正在更新 Canvas 75":"正在安装 Canvas 75";
            progress=0;SetBusy(true);
            detail.ForeColor=Muted;
            detail.Text=target;
            var next=Path.Combine(target,"app-"+Guid.NewGuid().ToString("N"));
            await Task.Run(()=>Extract(next,percent=>BeginInvoke((Action)(()=>{
                progress=percent;
                if(progress==100)stage="正在创建快捷方式";
                Invalidate();
            }))));
            try {
                WindowsInstall.ActivateInstalled(next);
                stage="正在打开 Canvas 75";progress=100;Refresh();
                Process.Start(new ProcessStartInfo(Path.Combine(next,"Canvas75.exe")){WorkingDirectory=next});
            } catch {
                WindowsInstall.RestoreRoot(previousRoot);
                if(active!=null)WindowsInstall.SetActive(active);
                throw;
            }
            busy=false; Close();
        } catch(Exception e) {
            WindowsInstall.RestoreRoot(previousRoot);
            SetBusy(false);
            detail.ForeColor=Color.FromArgb(186,57,50);
            detail.Text=e is UnauthorizedAccessException?"无法写入这个文件夹，请选择当前账户有写入权限的位置。":
                e is PathTooLongException?"安装路径过长，请选择更短的路径。":e.Message;
        }
    }
    [STAThread] static int Main(string[] args) {
        if (args.Length==2 && args[0]=="--extract") {
            try { Extract(Path.GetFullPath(args[1])); return 0; } catch { return 1; }
        }
        int pid;
        bool update=args.Length==2 && args[0]=="--update" && Int32.TryParse(args[1],out pid);
        if(update) { try { Process.GetProcessById(Int32.Parse(args[1])).WaitForExit(); } catch(ArgumentException) {} }
        SetProcessDPIAware();
        Application.EnableVisualStyles();
        Application.SetCompatibleTextRenderingDefault(false);
        try { Application.Run(new Setup(update)); }
        catch(Exception e) { MessageBox.Show(e.Message,"Canvas 75 安装程序",MessageBoxButtons.OK,MessageBoxIcon.Warning);return 1; }
        return 0;
    }
}
