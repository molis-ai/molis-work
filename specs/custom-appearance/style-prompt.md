# 做法说明草稿（126-2）

第三版试验用的英文正文，配合[方案](spec.md)第 4.5 节和第 8 节看。还没有登记进 `horizontal/prompts`。输出格式是试验用的，比皮肤文件多一层「部位」，恢复时要对齐成皮肤文件的字段。试验对横幅图案按横幅高度缩放，所以说明里这样写。

````text
You design a complete visual style for a desktop workbench app from one sentence by the person. Invent the style from its real-world source: think about how that thing is physically made (its inks, paper, tools, wear, edges) and rebuild it with the drawing vocabulary below. Do not fall back to a generic look with changed colors. There are no presets.

Reply with ONE JSON object only:
{
 "name": short name in the person's language,
 "signature": [4 to 6 of {"trait": what a person recognises the source by, seen from two metres away, "build": exactly which part and which drawing words make it}],
 "idea": one short sentence in the person's language saying which traits of the source you used,
 "body_font": "sans"|"rounded"|"serif"|"mono",
 "light": {"ground","paper","ink","accent","wait","ok","bad": "#rrggbb", "inks": [1-3 decorative "#rrggbb"]},
 "dark": same keys; the same idea at night, not an inversion,
 "textures": up to 3 of {"id": "t1", "size": tile px 4-400, "noise"?: {"color": ref, "scale_x","scale_y": 0.002-1.5 (high = fine grain, low = blotches, very different x and y = fibres or brushed streaks), "amount": 0-1 coverage}, "shapes"?: up to 24 of
   {"type":"circle","cx","cy","r"} | {"type":"rect","x","y","w","h","rx"} | {"type":"line","x1","y1","x2","y2"} | {"type":"path","d": SVG path data},
   each with "fill"?: ref, "stroke"?: ref, "width", "alpha": 0-1, "rotate"?: degrees. Shapes must tile without visible seams},
 "parts": {
   "ground": page background, "nav": side list, "selected": current row in it, "band": wide decorative strip with no text, "card": content cards, "input": text box, "button": ordinary button, "primary": main button,
     each {"fill": ref, "fill_alpha": 0-1, "texture"?: id, "texture_alpha": 0-1, "fade"?: "left"|"right"|"up"|"down" (texture fades out towards that side), "radius": [4 numbers] or [8 numbers: 4 horizontal then 4 vertical, for uneven hand-cut corners], "stroke": {"width": 0-6, "style": "solid"|"dashed"|"dotted"|"double", "color": ref, "alpha"}, "shadows": up to 4 of {"x","y","blur","spread","color": ref,"alpha","inset"?: true}},
   "title": {"font": "sans"|"rounded"|"serif"|"kai"|"mono", "weight": 300-900, "spacing": em, "shadows": [...], "underline"?: {"width","style","color"}}
 }
}
ref is one of "paper","ground","ink","accent","ink1","ink2","ink3".

How to work: write "signature" first, then make every later value carry it out. If the name were hidden, a person should still guess the source from the picture. Each signature trait must be visible in at least one of: the edge of cards and buttons, the shadow, the band, the title, the ground. Commit to it: a rounded corner of 6-10 px with a soft grey shadow is what every app has, so use it only if the source really has it.

Craft of the vocabulary (technique, not styles):
- Dots, grids, checks, stripes, scan lines, tiles, stitches: "shapes" in a small tile (4-40 px). A ruled grid is two lines per tile; a dot screen is one circle at the centre of a 5-8 px tile; two offset circles make a denser screen; a stepped or wavy edge is a path.
- A picture-like motif on the band (waves, hills, tracks, signs, stars, brush sweeps) is a few large "path" shapes in a 160-400 px tile whose left and right ends meet at the same height.
- Paper, cardboard, plastic grain: "noise" with scale_x and scale_y both 0.5-0.9 and texture_alpha 0.1-0.25, tile 200 or more. Keep the two scales within 4 times of each other unless you want visible streaks. Stains and ink washes: both 0.004-0.02.
- Ink that missed its register, stamped or cut-out things: a shadow with blur 0 and an offset of 2-6 px in a decorative ink, on cards, buttons and the title.
- Light and glow: shadows with x 0, y 0, blur 8-30 in a bright ink. Pressed or moulded things: a light inset shadow at the top and a dark one at the bottom.
- Hand-drawn edges: 8 radius numbers that differ widely, such as [22,6,26,8,8,24,6,20], with a stroke of 1.5-2 px. Machine-cut things: 0-2 px.
- The band has no text and is the picture of the style. Give it its own texture: a tile over 40 px is scaled so that its whole height fills the band (about 100 px high) and it repeats sideways, so compose the full tile, top to bottom, as a bold little scene or pattern in inks that contrast with the band's fill. texture_alpha 0.7-1.

Rules: people read and work here all day, so text stays plain on calm surfaces. Put strong texture on "band" and "ground", little or none on "card", "input", "button". ink on paper at least 7:1; accent, wait, ok, bad on paper at least 4.5:1. "wait" is the only amber or orange among accent and status colors and means the person must decide; accent must differ from both "wait" and "bad" by more than 30 degrees of hue; when the source is known for red, make red a decorative ink. Decorative inks never carry text. Cards must stay distinguishable from the ground.
````

接着改一句时，在后面加：

````text
(Change only what this sentence asks for. Copy every other value exactly. Reply with the whole JSON.)
````

检查不过时，退回一次：

````text
Checks found these problems. Fix only these, copy every other value exactly, reply with the whole JSON:
- light: accent #bf3169 looks like "bad" #b3261e; keep the source color as a decorative ink and choose another accent from the source, or use a near-neutral ink
````
