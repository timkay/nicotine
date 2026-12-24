package org.nicotine.android;

import android.content.Context;
import android.graphics.Canvas;
import android.view.MotionEvent;
import android.view.View;
import org.nicotine.runtime.Bridge;

/** Concrete View subclass forwards drawing and touch events to its JS adapter. */
public final class CanvasView extends View {
    private long callback;
    public CanvasView(Context context, long callback) {
        super(context);
        this.callback = callback;
        setFocusable(true);
        setContentDescription("Nicotine graph. Tap the menu in the upper right of the graph for actions.");
    }
    @Override protected void onDraw(Canvas canvas) {
        if (callback != 0) Bridge.dispatch(callback, "draw", new Object[]{canvas, getWidth(), getHeight()});
    }
    @Override public boolean onTouchEvent(MotionEvent event) {
        if (callback == 0) return false;
        if (event.getAction() == MotionEvent.ACTION_UP) {
            Bridge.dispatch(callback, "click", new Object[]{event.getX(), event.getY()});
            performClick();
        }
        return true;
    }
    @Override public boolean performClick() { super.performClick(); return true; }
    public void close() { callback = 0; }
}
