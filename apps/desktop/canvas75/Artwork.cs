using System;
using System.Drawing;
using System.Drawing.Imaging;
using System.Drawing.Drawing2D;
using System.IO;
using System.Runtime.InteropServices;

// Render the workbench mark at each native Windows icon size.
class Artwork {
    [DllImport("kernel32.dll", CharSet=CharSet.Unicode, SetLastError=true)]
    static extern IntPtr BeginUpdateResource(string file, bool erase);
    [DllImport("kernel32.dll", CharSet=CharSet.Unicode, SetLastError=true)]
    static extern bool UpdateResource(IntPtr handle, IntPtr type, IntPtr name, ushort language, byte[] bytes, uint size);
    [DllImport("kernel32.dll", CharSet=CharSet.Unicode, SetLastError=true)]
    static extern bool EndUpdateResource(IntPtr handle, bool discard);
    static byte[] Draw(int size) {
        using (Bitmap image = new Bitmap(size,size))
        using (Graphics g = Graphics.FromImage(image))
        using (MemoryStream ms = new MemoryStream()) {
            g.SmoothingMode = SmoothingMode.AntiAlias;
            g.ScaleTransform(size/64f,size/64f);
            using (var shape = new GraphicsPath()) {
                shape.AddArc(0,0,28,28,180,90);shape.AddArc(36,0,28,28,270,90);
                shape.AddArc(36,36,28,28,0,90);shape.AddArc(0,36,28,28,90,90);
                shape.CloseFigure();g.FillPath(Brushes.White,shape);
            }
            CanvasMark.Draw(g,0,0,64);
            image.Save(ms,ImageFormat.Png);
            return ms.ToArray();
        }
    }
    static void Main(string[] args) {
        int[] sizes = {16,24,32,48,64,128,256};
        var lib = BeginUpdateResource(args[1],false);
        if(lib==IntPtr.Zero) throw new IOException("Cannot brand app");
        using(var raw = new MemoryStream())
        using(var group = new BinaryWriter(raw))
        using(var icon = new BinaryWriter(File.Create(args[0]))) {
            foreach(var f in new[]{icon,group}) { f.Write(65536); f.Write((short)sizes.Length); }
            int offset = 6+16*sizes.Length;
            for(int i=0;i<sizes.Length;i++) {
                byte[] pixels=Draw(sizes[i]);
                foreach(var f in new[]{icon,group}) {
                    f.Write((byte)sizes[i]); f.Write((byte)sizes[i]); f.Write((short)0);
                    f.Write((short)1); f.Write((short)32); f.Write(pixels.Length);
                }
                icon.Write(offset); group.Write((short)(i+1));
                long back = icon.BaseStream.Position;
                icon.BaseStream.Position=offset; icon.Write(pixels); icon.BaseStream.Position=back; offset+=pixels.Length;
                if(!UpdateResource(lib,(IntPtr)3,(IntPtr)(i+1),1033,pixels,(uint)pixels.Length)) throw new IOException("Icon resource");
            }
            if(!UpdateResource(lib,(IntPtr)14,(IntPtr)1,1033,raw.ToArray(),(uint)raw.Length) || !EndUpdateResource(lib,false)) throw new IOException("Icon group");
        }
    }
}
