using System.Drawing;

// Same 64-unit artwork as packages/workbench/public/logo.svg.
static class CanvasMark {
    internal static void Draw(Graphics g,float x,float y,float size) {
        var saved=g.Save();
        g.TranslateTransform(x,y);
        g.ScaleTransform(size/64f,size/64f);
        g.FillPolygon(Brushes.Black,new[]{new Point(32,8),new Point(58,54),new Point(46,54),
            new Point(32,29),new Point(18,54),new Point(6,54)});
        g.FillPolygon(Brushes.Black,new[]{new Point(32,40),new Point(40,54),new Point(24,54)});
        g.Restore(saved);
    }
}
