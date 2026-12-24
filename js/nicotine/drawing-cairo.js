// Native drawing operations; all calls use Nicotine’s installed thunks.
export function createDrawing(app) {
    const cairo = Native.library('libcairo.so.2');
    const extents = new Float64Array(6);
    let context, transparentFonts = null;
    function color(hex, alpha = 1.0) {
      cairo.void.cairo_set_source_rgba(context, ...app.rgba(hex, alpha));
    }
    return {
      cairo,
      begin(target, w, h, x, y, scale) {
        context = target;
        cairo.void.cairo_save(context);
        cairo.void.cairo_set_operator(context, 0);
        cairo.void.cairo_paint(context);
        cairo.void.cairo_set_operator(context, 2);
        cairo.void.cairo_translate(context, x, y);
        cairo.void.cairo_scale(context, scale, scale);
        cairo.void.cairo_set_line_cap(context, 1);
        if (app.transparent) {
          if (transparentFonts === null) {
            transparentFonts = cairo.ptr.cairo_font_options_create();
            cairo.void.cairo_font_options_set_antialias(transparentFonts, 2); // GRAY; subpixel RGB fringes need an opaque backdrop.
          }
          cairo.void.cairo_set_font_options(context, transparentFonts);
        }
      },
      end() { cairo.void.cairo_restore(context); },
      color,
      circle(x, y, radius) {
        cairo.void.cairo_new_path(context);
        cairo.void.cairo_arc(context, x, y, radius, 0.0, 2 * Math.PI);
      },
      rectangle(x, y, w, h) {
        cairo.void.cairo_new_path(context);
        cairo.void.cairo_rectangle(context, x, y, w, h);
      },
      clip() { cairo.void.cairo_clip(context); },
      fill() { cairo.void.cairo_fill(context); },
      stroke(lineWidth) {
        cairo.void.cairo_set_line_width(context, lineWidth);
        cairo.void.cairo_stroke(context);
      },
      gradient(x0, y0, x1, y1, radius, inner, outer) {
        const pattern = cairo.ptr.cairo_pattern_create_radial(x0, y0, 0.0, x1, y1, radius);
        try {
          cairo.void.cairo_pattern_add_color_stop_rgb(pattern, 0.0, ...app.rgba(inner).slice(0, 3));
          cairo.void.cairo_pattern_add_color_stop_rgb(pattern, 1.0, ...app.rgba(outer).slice(0, 3));
          cairo.void.cairo_set_source(context, pattern);
          cairo.void.cairo_fill_preserve(context);
        } finally {
          cairo.void.cairo_pattern_destroy(pattern);
        }
      },
      line(x1, y1, x2, y2, lineWidth, hex, alpha = 1.0) {
        cairo.void.cairo_new_path(context);
        color(hex, alpha);
        cairo.void.cairo_set_line_width(context, lineWidth);
        cairo.void.cairo_move_to(context, x1, y1);
        cairo.void.cairo_line_to(context, x2, y2);
        cairo.void.cairo_stroke(context);
      },
      text(value, x, y, size, hex = '282318', bold = true, center = true, alpha = 1.0) {
        cairo.void.cairo_select_font_face(context, 'sans-serif', 0, bold ? 1 : 0);
        cairo.void.cairo_set_font_size(context, size);
        color(hex, alpha);
        cairo.void.cairo_text_extents(context, value, extents.buffer);
        const offset = center ? extents[0] + extents[2] / 2 : 0;
        cairo.void.cairo_move_to(context, x - offset, y);
        cairo.void.cairo_show_text(context, value);
        return extents[4];
      },
      windowBorder(target, w, h) {
        // Rectangular, titleless Linux windows need an edge against neighboring
        // windows. Preserve shaped windows such as Clock and Ping.
        if (nicotine.platform !== 'linux' || !app.fullWindowInput) return;
        cairo.void.cairo_save(target);
        try {
          cairo.void.cairo_identity_matrix(target);
          cairo.void.cairo_reset_clip(target);
          cairo.void.cairo_set_source_rgba(target, ...app.rgba(app.theme.border));
          cairo.void.cairo_set_line_width(target, 1.0);
          cairo.void.cairo_rectangle(target, 0.5, 0.5, w - 1.0, h - 1.0);
          cairo.void.cairo_stroke(target);
        } finally { cairo.void.cairo_restore(target); }
      },
      paintSurface(surface, w, h) {
        const target = cairo.ptr.cairo_create(surface);
        try {
          app.draw(target, w, h);
          this.windowBorder(target, w, h);
        } finally {
          cairo.void.cairo_destroy(target);
          cairo.void.cairo_surface_flush(surface);
          cairo.void.cairo_surface_destroy(surface);
        }
      },
      render(path, w, h) {
        const surface = cairo.ptr.cairo_image_surface_create(0, w, h);
        const target = cairo.ptr.cairo_create(surface);
        try {
          app.draw(target, w, h);
          this.windowBorder(target, w, h);
          app.check(cairo.cairo_surface_write_to_png(surface, path) === 0, 'PNG write');
        } finally {
          cairo.void.cairo_destroy(target);
          cairo.void.cairo_surface_destroy(surface);
        }
      },
      close() { if (transparentFonts !== null) { cairo.void.cairo_font_options_destroy(transparentFonts); transparentFonts = null; } },
    };
  }
