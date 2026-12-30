using System;
using System.Diagnostics;
using System.Drawing;
using System.IO;
using System.Linq;
using System.Windows.Forms;
using System.Reflection;
[assembly: AssemblyTitle("Canvas 75 版本管理")]
[assembly: AssemblyProduct("Canvas 75")]

internal sealed class Maintenance : Form {
    readonly ListView entries=new ListView();
    readonly Button restore=new Button(), clean=new Button(), remove=new Button();
    readonly Label details=new Label();
    Maintenance() {
        Text="Canvas 75  ·  版本管理";
        ClientSize=new Size(620,410);StartPosition=FormStartPosition.CenterScreen;
        Font=new Font("Microsoft YaHei UI",10);
        Icon=Icon.ExtractAssociatedIcon(Application.ExecutablePath);
        BackColor=Color.White;MaximizeBox=false;FormBorderStyle=FormBorderStyle.FixedDialog;
        var title=new Label{Text="管理本机版本",Font=new Font(Font.FontFamily,15,FontStyle.Bold)};
        title.SetBounds(24,18,520,38);Controls.Add(title);
        details.Text="切换版本前请先保存工作并退出桌面版。清理和卸载保留画布、备份、素材及授权。";
        details.SetBounds(25,65,570,50);Controls.Add(details);
        entries.SetBounds(26,116,568,208);entries.View=View.Details;entries.FullRowSelect=true;entries.MultiSelect=false;
        entries.HideSelection=false;entries.Columns.Add("版本",170);entries.Columns.Add("安装时间",254);entries.Columns.Add("状态",108);Controls.Add(entries);
        entries.SelectedIndexChanged+=(sender,e)=>EnableActions();
        Make(restore,"切换到所选版本",436,158); Make(clean,"清理所选旧版",285,140);Make(remove,"卸载桌面版",26,140);
        remove.ForeColor=Color.Firebrick;
        restore.Click+=(sender,e)=>Run(()=>Switch());
        clean.Click+=(sender,e)=>Run(()=>Clean());
        remove.Click+=(sender,e)=>Run(()=>BeginRemove());
        RefreshVersions();
    }
    void Make(Button b,string label,int x,int w) {
        b.Text=label;b.SetBounds(x,346,w,40);b.FlatStyle=FlatStyle.Flat;
        b.ForeColor=Color.FromArgb(41,41,45);Controls.Add(b);
    }
    void Run(Action task) {
        try {task();}
        catch(Exception ex){ MessageBox.Show(this,ex.Message,"Canvas 75",MessageBoxButtons.OK,MessageBoxIcon.Warning); }
    }
    static string[] Versions(){
        if(!Directory.Exists(WindowsInstall.Root))return new string[0];
        return Directory.GetDirectories(WindowsInstall.Root,"app-*").Where(p=>WindowsInstall.ValidFolder(p)&&WindowsInstall.VersionOf(p)!=null).OrderByDescending(p=>Directory.GetCreationTimeUtc(p)).ToArray();
    }
    void RefreshVersions(){
        entries.Items.Clear();
        foreach(var dir in Versions()){
            var current=dir==WindowsInstall.Active();
            var item=new ListViewItem(new[]{"v"+WindowsInstall.VersionOf(dir),Directory.GetCreationTime(dir).ToString("yyyy-MM-dd HH:mm"),current?"当前版本":"已保留"});
            item.Tag=dir;
            if(current)item.ForeColor=Color.Black;
            entries.Items.Add(item);
        }
        if(entries.Items.Count==0)details.Text="尚未安装。便携版无需卸载，退出程序后保留数据目录即可。";
        EnableActions();
    }
    string Selected(){return entries.SelectedItems.Count==0?null:(string)entries.SelectedItems[0].Tag;}
    void EnableActions() {
        restore.Enabled=clean.Enabled=Selected()!=null&&Selected()!=WindowsInstall.Active();
        remove.Enabled=entries.Items.Count>0;
    }
    static bool Ask(string text) {
        return MessageBox.Show(text,"Canvas 75",MessageBoxButtons.YesNo,MessageBoxIcon.Warning,MessageBoxDefaultButton.Button2)==DialogResult.Yes;
    }
    void Switch() {
        string choice=Selected();
        if(choice==null)return;
        if(Versions().Any(WindowsInstall.Busy))throw new IOException("请先退出桌面版，包括托盘窗口。");
        if(!Ask("切换到 v"+WindowsInstall.VersionOf(choice)+"？\n将更新开始菜单和桌面快捷方式。旧版可能不支持新版项目功能，建议先备份。"))return;
        WindowsInstall.SetActive(choice);RefreshVersions();
    }
    void Clean(){
        string dir=Selected();if(dir==null || dir==WindowsInstall.Active())return;
        if(!Ask("清理旧版 v"+WindowsInstall.VersionOf(dir)+" 的程序文件？\n清理后不能再切换到这个版本。\n"+dir))return;
        WindowsInstall.RemoveVersion(dir,false);RefreshVersions();
    }
    static void BeginRemove() {
        string copy=Path.Combine(Path.GetTempPath(),"Canvas75-Uninstall-"+Guid.NewGuid().ToString("N")+".exe");
        File.Copy(Application.ExecutablePath,copy,false);
        Process.Start(copy,"--remove "+Process.GetCurrentProcess().Id);
        Application.Exit();
    }
    static void Uninstall(int parent) {
        WindowsInstall.ConfirmInstalledRoot();
        if(!Ask("卸载以下目录中的 Canvas 75 和保留的程序版本？\n"+WindowsInstall.Root+"\n将保留本机画布、历史备份、素材、授权和管理后台。"))return;
        try {
            using(var previous=Process.GetProcessById(parent)) {
                if(String.Equals(previous.ProcessName,"Canvas75Manager",StringComparison.OrdinalIgnoreCase))previous.WaitForExit();
            }
        } catch(ArgumentException){}
        var versions=Versions();
        if(versions.Any(WindowsInstall.Busy))throw new IOException("请退出正在运行的桌面版，再重新卸载。");
        foreach(string folder in versions)WindowsInstall.RemoveVersion(folder,true);
        WindowsInstall.Unregister();
        MessageBox.Show("桌面程序已卸载。数据保留在当前用户的 Canvas75Desktop 目录。","Canvas 75");
    }
    [STAThread] static int Main(string[] args){
        Application.EnableVisualStyles();
        Application.SetCompatibleTextRenderingDefault(false);
        try {
            if(args.Length==2&&args[0]=="--inspect") return WindowsInstall.VersionOf(Path.GetFullPath(args[1]))!=null?0:2;
            if(args.Length==1&&args[0]=="--uninstall"){BeginRemove();return 0;}
            int pid;
            if(args.Length==2&&args[0]=="--remove"&&Int32.TryParse(args[1],out pid)){
                Uninstall(pid);return 0;
            }
            Application.Run(new Maintenance());return 0;
        }catch(Exception e){MessageBox.Show(e.Message,"Canvas 75",MessageBoxButtons.OK,MessageBoxIcon.Warning);return 1;}
    }
}
