import { Extension } from "@tiptap/core";
import type { Node as ProseMirrorNode } from "@tiptap/pm/model";
import { Plugin, PluginKey } from "@tiptap/pm/state";
import { Decoration, DecorationSet } from "@tiptap/pm/view";

const BETWEEN_ADDRESSEES = /^\s*(?:[,，、&]|和|跟|与|and\s)?\s*$/iu;

/** Marks the model chips that open the draft: they get the message, later ones are only mentioned. */
function addresseeDecorations(doc: ProseMirrorNode): DecorationSet {
  const decorations: Decoration[] = [];
  let opening = true;
  doc.descendants((node, pos) => {
    if (!opening || !node.isInline) return opening;
    if (node.type.name === "composer-model")
      decorations.push(Decoration.node(pos, pos + node.nodeSize, { "data-model-addressee": "" }));
    else if (node.isText) opening = BETWEEN_ADDRESSEES.test(node.text ?? "");
    else
      opening = node.type.name === "composer-context-reference" || node.type.name === "hardBreak";
    return false;
  });
  return decorations.length === 0 ? DecorationSet.empty : DecorationSet.create(doc, decorations);
}

const ComposerAddresseesKey = new PluginKey<DecorationSet>("composer-addressees");

export const ComposerAddresseesExtension = Extension.create({
  name: "composer-addressees",
  addProseMirrorPlugins() {
    return [
      new Plugin<DecorationSet>({
        key: ComposerAddresseesKey,
        state: {
          init: (_, { doc }) => addresseeDecorations(doc),
          apply: (tr, old) => (tr.docChanged ? addresseeDecorations(tr.doc) : old),
        },
        props: { decorations: (state) => ComposerAddresseesKey.getState(state) },
      }),
    ];
  },
});
