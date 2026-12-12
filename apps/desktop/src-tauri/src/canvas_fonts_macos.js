// Use the same AppKit inventory as the Settings picker, in a process with a main thread.
ObjC.import("AppKit");
ObjC.import("CoreText");
ObjC.bindFunction("CTFontCopyAttribute", ["id", ["id", "id"]]);
ObjC.bindFunction("CTFontCopyVariationAxes", ["id", ["id"]]);
ObjC.bindFunction("CTFontCopyTable", ["id", ["id", "uint32", "uint32"]]);

function run(argv) {
  const manager = $.NSFontManager.sharedFontManager;
  const installed = ObjC.deepUnwrap(manager.availableFontFamilies);
  const faces = [];
  for (const requested of JSON.parse(argv[0])) {
    const family = installed.find(name => name.toLowerCase() === requested.toLowerCase());
    if (!family) continue;
    for (const [name, , , traits] of ObjC.deepUnwrap(manager.availableMembersOfFontFamily(family)) ?? []) {
      const font = $.NSFont.fontWithNameSize(name, 12);
      const path = ObjC.unwrap($.CTFontCopyAttribute(font, "NSCTFontFileURLAttribute").path) ?? "";
      const axes = ObjC.deepUnwrap($.CTFontCopyVariationAxes(font)) ?? [];
      const axis = axes.find(a => a.NSCTVariationAxisIdentifier === 0x77676874);
      const table = $.CTFontCopyTable(font, 0x4f532f32, 0);
      let weight = traits & 2 ? 700 : 400;
      if (table.length >= 6) {
        const encoded = ObjC.unwrap(table.base64EncodedStringWithOptions(0));
        const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
        // Bytes 4 and 5 of OS/2 contain usWeightClass.
        weight = ((alphabet.indexOf(encoded[5]) & 15) << 12) |
          (alphabet.indexOf(encoded[6]) << 6) | alphabet.indexOf(encoded[7]);
      }
      faces.push({family, source: path.startsWith("/System/") ? "system" : "user-installed",
        minWeight: axis?.NSCTVariationAxisMinimumValue ?? weight,
        maxWeight: axis?.NSCTVariationAxisMaximumValue ?? weight,
        style: traits & 1 ? "italic" : "normal"});
    }
  }
  return JSON.stringify(faces);
}
