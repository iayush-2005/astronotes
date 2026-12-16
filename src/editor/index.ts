// The note editor: CodeMirror 6 (MIT) with AstroNotes' Markdown, live preview, suggestions and
// shortcuts. Loaded on demand (see loadEditor in app.js); until it arrives, and if it can't load,
// the plain text box keeps working.
import { EditorState } from '@codemirror/state';
import { EditorView, keymap, drawSelection, placeholder } from '@codemirror/view';
import { history, defaultKeymap, historyKeymap } from '@codemirror/commands';
import { Language, LanguageSupport, languageDataProp } from '@codemirror/language';
import { markdownLanguage, insertNewlineContinueMarkup, deleteMarkupBackward } from '@codemirror/lang-markdown';
import { autocompletion, completionKeymap } from '@codemirror/autocomplete';
import { astroParser } from './markdown-ext';
import { livePreview, noteExists } from './live-preview';
import { toggleWrap, insertLink, wikiLinkCompletion, tagCompletion } from './commands';
import './editor.css';

// Tagging the document with markdownLanguage's data (as markdown() does) lets lang-markdown's list
// commands recognise this language: Enter continues a list, Backspace removes a bullet. This is
// markdown() without the HTML and code-language support we don't use, which halves the size.
const parser = astroParser.configure({ props: [languageDataProp.add({ Document: markdownLanguage.data })] });
export const astroMarkdown = new LanguageSupport(new Language(markdownLanguage.data, parser, [], 'markdown'));

export interface NoteEditorOptions {
  doc: string;
  selection?: { anchor: number; head: number };
  onChange(doc: string): void;
  noteTitles(): string[];
  tags(): string[];
  noteExists(title: string): boolean;
  ariaLabel?: string;
}
export interface NoteEditor {
  getValue(): string;
  focus(): void;
  destroy(): void;
  view: EditorView;
}

export function createNoteEditor(parent: HTMLElement, o: NoteEditorOptions): NoteEditor {
  const len = o.doc.length, clamp = (n: number) => Math.max(0, Math.min(len, n));
  const view = new EditorView({
    parent,
    state: EditorState.create({
      doc: o.doc,
      selection: o.selection ? { anchor: clamp(o.selection.anchor), head: clamp(o.selection.head) } : undefined,
      extensions: [
        astroMarkdown,
        history(),
        drawSelection(),
        EditorView.lineWrapping,
        placeholder('Write in Markdown…  [[ links a note · # adds a tag'),
        noteExists.of(o.noteExists),
        livePreview,
        autocompletion({ override: [wikiLinkCompletion(o.noteTitles), tagCompletion(o.tags)], icons: false, defaultKeymap: false }),
        keymap.of([
          ...completionKeymap,
          { key: 'Mod-b', run: toggleWrap('**') },
          { key: 'Mod-i', run: toggleWrap('*') },
          { key: 'Mod-k', run: insertLink },
          { key: 'Enter', run: insertNewlineContinueMarkup },
          { key: 'Backspace', run: deleteMarkupBackward },
          ...historyKeymap,
          ...defaultKeymap,
        ]),
        EditorView.contentAttributes.of({ id: 'body', 'aria-label': o.ariaLabel ?? 'Note text in Markdown', spellcheck: 'true', autocapitalize: 'sentences' }),
        EditorView.updateListener.of(u => { if (u.docChanged) o.onChange(u.state.doc.toString()); }),
      ],
    }),
  });
  return { view, getValue: () => view.state.doc.toString(), focus: () => view.focus(), destroy: () => view.destroy() };
}
