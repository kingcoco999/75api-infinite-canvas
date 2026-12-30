using System;
using System.Drawing;
using System.Drawing.Drawing2D;
using System.Drawing.Text;
using System.Runtime.InteropServices;
using System.Windows.Forms;

partial class Setup {
    const int W=620, H=410;
    const string InstallerTitle="AI内容制作组";
    static readonly Color Ink=Color.FromArgb(20,20,22), Muted=Color.FromArgb(97,97,103),
        Accent=Color.FromArgb(23,23,25), Line=Color.FromArgb(213,213,218);
    readonly TextBox location=new TextBox();
    readonly ActionButton browse=new ActionButton(), reset=new ActionButton(), start=new ActionButton();
    readonly ActionButton minimize=new ActionButton(), close=new ActionButton();
    readonly Label detail=new Label();
    float scale;
    int progress;
    string stage;
    [DllImport("user32.dll")] static extern bool SetProcessDPIAware();
    [DllImport("user32.dll")] static extern bool ReleaseCapture();
    [DllImport("user32.dll")] static extern IntPtr SendMessage(IntPtr handle,int message,IntPtr w,IntPtr l);
    int Px(float n) { return (int)Math.Round(n*scale); }
    static Font Face(float px,bool bold=false,string family="Microsoft YaHei UI") {
        return new Font(family,px,bold?FontStyle.Bold:FontStyle.Regular,GraphicsUnit.Pixel);
    }
    static GraphicsPath Round(float x,float y,float w,float h,float radius) {
        float d=radius*2;
        var path=new GraphicsPath();
        path.AddArc(x,y,d,d,180,90);path.AddArc(x+w-d,y,d,d,270,90);
        path.AddArc(x+w-d,y+h-d,d,d,0,90);path.AddArc(x,y+h-d,d,d,90,90);
        path.CloseFigure();return path;
    }
    static void Box(Graphics g,float x,float y,float w,float h,float r,Color fill,Color edge) {
        using(var path=Round(x,y,w,h,r))
        using(var brush=new SolidBrush(fill))
        using(var pen=new Pen(edge)) {
            g.FillPath(brush,path);g.DrawPath(pen,path);
        }
    }
    static void Caption(Graphics g,string text,Font font,Color color,RectangleF bounds,StringAlignment align) {
        using(font)
        using(var brush=new SolidBrush(color))
        using(var fmt=new StringFormat {Alignment=align, LineAlignment=StringAlignment.Center,FormatFlags=StringFormatFlags.NoWrap}) {
            g.DrawString(text,font,brush,bounds,fmt);
        }
    }
    sealed class ActionButton : Button {
        internal string Kind;
        bool hover;
        internal ActionButton() {
            FlatStyle=FlatStyle.Flat; FlatAppearance.BorderSize=0;
            BackColor=Color.White; Cursor=Cursors.Hand;
            SetStyle(ControlStyles.OptimizedDoubleBuffer|ControlStyles.AllPaintingInWmPaint|ControlStyles.UserPaint|ControlStyles.Opaque,true);
        }
        protected override void OnMouseEnter(EventArgs e){hover=true;Invalidate();base.OnMouseEnter(e);}
        protected override void OnMouseLeave(EventArgs e){hover=false;Invalidate();base.OnMouseLeave(e);}
        protected override void OnPaint(PaintEventArgs e) {
            var g=e.Graphics;
            var owner=(Setup)Parent;
            float s=owner.scale,w=Width/s,h=Height/s,cx=w/2,cy=h/2;
            // Every frame owns all pixels, including the rounded corners while disabled.
            g.Clear(Color.White);
            g.ScaleTransform(s,s);
            g.SmoothingMode=SmoothingMode.AntiAlias;
            g.TextRenderingHint=TextRenderingHint.AntiAliasGridFit;
            bool hot=hover&&Enabled, primary=Kind=="primary";
            if(Kind=="close" || Kind=="min") {
                var state=g.Save();
                g.TranslateTransform(-Left/s,-Top/s);
                Header(g);
                g.Restore(state);
                if(hot)Box(g,1,1,w-2,h-2,6,Kind=="close"?Color.FromArgb(215,64,69):Color.FromArgb(24,45,45,49),Color.Transparent);
                using(var p=new Pen(!Enabled?Color.FromArgb(170,170,176):hot&&Kind=="close"?Color.White:Muted,1.5f)) {
                    if(Kind=="min")g.DrawLine(p,cx-5,cy,cx+5,cy);
                    else {g.DrawLine(p,cx-5,cy-5,cx+5,cy+5);g.DrawLine(p,cx-5,cy+5,cx+5,cy-5);}
                }
                return;
            }
            Color ink=primary?Color.White:Accent;
            if(primary)Box(g,1,1,w-2,h-2,10,!Enabled?Color.FromArgb(144,144,149):hot?Color.FromArgb(53,53,58):Accent,Color.Transparent);
            if(Kind=="browse")Box(g,1,1,w-2,h-2,9,hot?Color.FromArgb(230,230,234):Color.FromArgb(245,245,247),Color.FromArgb(219,219,224));
            if(Kind=="reset" && hot)ink=Color.FromArgb(95,95,102);
            Caption(g,Text,Face(Kind=="reset"?13:15,primary),ink,new RectangleF(0,0,primary&&Enabled?w-24:w,h),StringAlignment.Center);
            if(primary&&Enabled)using(var p=new Pen(Color.White,1.8f)) {
                p.StartCap=p.EndCap=LineCap.Round;
                g.DrawLine(p,w-39,cy,w-25,cy);g.DrawLine(p,w-31,cy-6,w-25,cy);g.DrawLine(p,w-31,cy+6,w-25,cy);
            }
            if(Focused && ShowFocusCues)using(var p=new Pen(ink){DashStyle=DashStyle.Dot})
                using(var outline=Round(5,5,w-10,h-10,5))g.DrawPath(p,outline);
        }
    }
    void Place(Control c,int x,int y,int w,int h) {
        c.SetBounds(Px(x),Px(y),Px(w),Px(h));Controls.Add(c);
    }
    void ButtonAt(ActionButton b,string kind,string label,int x,int y,int w,int h,EventHandler click) {
        b.Kind=kind;b.Text=label;b.AccessibleName=label;
        b.TabStop=kind!="min"&&kind!="close";
        b.Click+=click; Place(b,x,y,w,h);
    }
    void LayoutInstaller() {
        Text=InstallerTitle;
        AutoScaleMode=AutoScaleMode.None;FormBorderStyle=FormBorderStyle.None;
        using(var screen=Graphics.FromHwnd(IntPtr.Zero))scale=screen.DpiX/96f;
        ClientSize=new Size(Px(W),Px(H));
        Font=Face(14*scale);BackColor=Color.White;DoubleBuffered=true;
        Icon=Icon.ExtractAssociatedIcon(Application.ExecutablePath);
        StartPosition=FormStartPosition.CenterScreen;MaximizeBox=false;
        location.BorderStyle=BorderStyle.None;location.Font=Face(14*scale,false,"Segoe UI");
        location.ForeColor=Ink;location.BackColor=Color.White;location.AccessibleName="安装位置";
        location.Enter+=(s,e)=>Invalidate();location.Leave+=(s,e)=>Invalidate();
        location.TextChanged+=(s,e)=>UpdateSpace();
        Place(location,77,233,386,22);
        location.Top=Px(245)-location.Height/2;
        ButtonAt(browse,"browse","浏览…",488,221,98,48,(s,e)=>ChooseFolder());
        ButtonAt(reset,"reset","恢复默认",516,178,76,32,(s,e)=>SetPath(WindowsInstall.DefaultRoot));
        ButtonAt(start,"primary","安装并打开",406,341,180,50,(s,e)=>StartInstall());
        ButtonAt(minimize,"min","最小化",536,9,34,30,(s,e)=>WindowState=FormWindowState.Minimized);
        ButtonAt(close,"close","关闭",575,9,34,30,(s,e)=>Close());
        detail.ForeColor=Muted;detail.Font=Face(13*scale); detail.UseMnemonic=false;
        Place(detail,34,278,552,42);
        AcceptButton=start;CancelButton=close;
        FormClosing+=(s,e)=>{if(busy && e.CloseReason==CloseReason.UserClosing)e.Cancel=true;};
        Shown+=(s,e)=>{start.Focus();if(autoUpdate)StartInstall();};
    }
    protected override void OnMouseDown(MouseEventArgs e) {
        base.OnMouseDown(e);
        if(e.Button==MouseButtons.Left && e.Y<Px(163)){
            ReleaseCapture(); SendMessage(Handle,0xA1,(IntPtr)2,IntPtr.Zero);
        } else if(!busy && e.Y>=Px(222) && e.Y<=Px(268))location.Focus();
    }
    static void Header(Graphics g) {
        using(var wash=new LinearGradientBrush(new Rectangle(0,0,W,164),Color.FromArgb(251,251,252),Color.FromArgb(232,233,236),10f))
            g.FillRectangle(wash,0,0,W,164);
        for(int x=185;x<W;x+=14)using(var dot=new SolidBrush(Color.FromArgb(Math.Min(48,(x-185)/5),88,88,90)))
            for(int y=7;y<164;y+=14)g.FillEllipse(dot,x,y,1.65f,1.65f);
        using(var wire=new Pen(Color.FromArgb(108,112,112,118),1.2f)){
            g.DrawBezier(wire,237,164,316,164,327,110,431,110);
            g.DrawBezier(wire,519,110,575,110,578,66,622,66);
            foreach(var point in new[]{new Point(313,143),new Point(569,93)}) {
                g.FillEllipse(Brushes.White,point.X-5,point.Y-5,10,10);
                g.DrawEllipse(wire,point.X-5,point.Y-5,10,10);
            }
        }
        CanvasMark.Draw(g,404,15,136);
        Caption(g,InstallerTitle,Face(28,true),Ink,new RectangleF(31,36,358,60),StringAlignment.Near);
        Caption(g,"Windows 桌面版",Face(15),Muted,new RectangleF(35,99,126,27),StringAlignment.Near);
        Box(g,166,99,76,27,13,Color.FromArgb(228,228,232),Color.Transparent);
        Caption(g,VersionLabel,Face(14,true,"Segoe UI"),Accent,new RectangleF(166,98,76,27),StringAlignment.Center);
    }
    protected override void OnPaint(PaintEventArgs e) {
        base.OnPaint(e);
        var g=e.Graphics;
        g.ScaleTransform(scale,scale);
        g.SmoothingMode=SmoothingMode.AntiAlias;
        g.TextRenderingHint=TextRenderingHint.AntiAliasGridFit;
        Header(g);
        Caption(g,busy?stage:"安装位置",Face(16,true),Ink,new RectangleF(32,177,476,34),StringAlignment.Near);
        if(!busy) {
            Box(g,35,222,441,46,9,Color.White,location.Focused?Accent:Line);
            using(var p=new Pen(Muted,1.65f){LineJoin=LineJoin.Round})
                g.DrawPolygon(p,new[]{new Point(51,238),new Point(58,238),new Point(61,241),new Point(69,241),new Point(69,252),new Point(51,252)});
        } else {
            Caption(g,progress+"%",Face(18,true,"Segoe UI"),Accent,new RectangleF(482,177,104,34),StringAlignment.Far);
            Box(g,35,238,550,10,5,Color.FromArgb(234,234,237),Color.Transparent);
            if(progress>0)Box(g,35,238,Math.Max(10,progress*5.5f),10,5,Accent,Color.Transparent);
        }
        using(var line=new Pen(Color.FromArgb(234,234,237))) g.DrawLine(line,35,322,585,322);
        using(var border=new Pen(Line))g.DrawRectangle(border,0,0,W-1,H-1);
    }
}
