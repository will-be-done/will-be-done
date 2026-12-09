import { Extension } from "@tiptap/core";
import { Plugin, PluginKey } from "@tiptap/pm/state";

import { linkHref } from "./linkHref";

// Opens links on click while editing; Shift and Alt clicks still select.
export const LinkClick = Extension.create({
  name: "linkClick",
  addProseMirrorPlugins() {
    return [
      new Plugin({
        key: new PluginKey("linkClick"),
        props: {
          handleClick: (view, _pos, event) => {
            if (event.button !== 0 || event.shiftKey || event.altKey) {
              return false;
            }
            const anchor =
              event.target instanceof Element
                ? event.target.closest("a[href]")
                : null;
            if (!anchor || !view.dom.contains(anchor)) return false;
            const href = linkHref(
              anchor.getAttribute("href") ?? "",
              anchor.textContent ?? "",
            );
            if (!href) return false;
            window.open(href, "_blank", "noopener,noreferrer");
            return true;
          },
        },
      }),
    ];
  },
});
