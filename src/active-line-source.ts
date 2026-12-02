import Editor from '@toast-ui/editor';
import { DOMParser, DOMSerializer, type Node as PMNode, type Fragment } from 'prosemirror-model';
import { TextSelection, type EditorState } from 'prosemirror-state';
import { currentSourceBlock, replaceSourceBlock } from './active-line-model.ts';
import type { PluginContext } from '@toast-ui/editor';
import { normalizeEscapedLinks } from './escaped-links.ts';

// Use the same Markdown parser/serializer as the document, including tables and HTML sanitation.
let converter: Editor | undefined;
function codec(): Editor {
  if (!converter) {
    const el = document.createElement('div');
    converter = new Editor({el,height:'100px',initialEditType:'wysiwyg',initialValue:'',toolbarItems:[],usageStatistics:false,autofocus:false});
  }
  return converter;
}
function sourceOf(node: PMNode, state: EditorState): string {
  const el = document.createElement('div');
  el.append(DOMSerializer.fromSchema(state.schema).serializeNode(node));
  codec().setHTML(el.innerHTML, false);
  return codec().getMarkdown();
}
function parse(source: string, state: EditorState): Fragment {
  codec().setMarkdown(normalizeEscapedLinks(source), false);
  const el = document.createElement('div'); el.innerHTML = codec().getHTML();
  return DOMParser.fromSchema(state.schema).parse(el).content;
}
/** One source input overlays the selected text block; the ProseMirror document stays structured. */
export function activeLineSource({pmState,pmView}: PluginContext) {
  const key = new pmState.PluginKey('active-line-source');
  let range: {from:number;size:number} | null = null;
  let height=0, visible=false;
  let refresh: (()=>void) | undefined;
  return {wysiwygPlugins:[()=>new pmState.Plugin({
    key,
    props:{
      decorations(state) {
        if (!visible || !range || !state.doc.nodeAt(range.from)) return null;
        const decorations=[];
        for(let pos=range.from;pos<range.from+range.size;) {
          const node=state.doc.nodeAt(pos);if(!node)break;
          decorations.push(pmView.Decoration.node(pos,pos+node.nodeSize,{class:pos===range.from?'active-source-original':'active-source-extra',style:pos===range.from?`min-height:${height}px`:''}));pos+=node.nodeSize;
        }
        return pmView.DecorationSet.create(state.doc,decorations);
      },
      handleDOMEvents:{focus(){queueMicrotask(()=>refresh?.());return false;},compositionend(){setTimeout(()=>refresh?.(),50);return false;}},
    },
    view(view) {
      const host=view.dom.closest<HTMLElement>('.editor-instance') ?? view.dom.parentElement!;
      const input=document.createElement('textarea');
      input.className='active-line-source'; input.setAttribute('aria-label','当前段落 Markdown 源码');
      input.spellcheck=false; input.hidden=true;
      const error=document.createElement('div'); error.className='active-line-source-error';error.setAttribute('role','alert');error.hidden=true;
      const viewport=view.dom.closest<HTMLElement>('.toastui-editor-ww-container') ?? view.dom.parentElement!;
      const layer=document.createElement('div');layer.className='active-line-layer';layer.hidden=true;layer.append(input,error);host.append(layer);
      let applying=false, composing=false, scheduled=false, destroyed=false;
      let baseline='', suspended=false;
      const redraw=()=>view.dispatch(view.state.tr.setMeta(key,true).setMeta('addToHistory',false));
      const position=()=>{
        if (!visible || !range) return;
        const dom=view.nodeDOM(range.from);
        if (!(dom instanceof HTMLElement)) return;
        const r=dom.getBoundingClientRect(), h=host.getBoundingClientRect(), v=viewport.getBoundingClientRect();
        layer.style.left=`${v.left-h.left+host.scrollLeft}px`;layer.style.top=`${v.top-h.top+host.scrollTop}px`;layer.style.width=`${viewport.clientWidth}px`;layer.style.height=`${viewport.clientHeight}px`;
        const font=getComputedStyle(dom); input.style.font=font.font;input.style.lineHeight=font.lineHeight;input.style.letterSpacing=font.letterSpacing;
        input.style.left=`${r.left-v.left}px`;
        input.style.top=`${r.top-v.top}px`;
        input.style.width=`${r.width}px`;
        input.style.height='0px';input.style.height=`${Math.max(input.scrollHeight,32)}px`;
        error.style.left=input.style.left;error.style.top=`${r.top-v.top+input.scrollHeight}px`;
        const next=Math.ceil(input.scrollHeight);
        if (height!==next) {height=next;redraw();}
      };
      const hide=()=>{
        if (!visible) return;
        visible=false;range=null;layer.hidden=true;input.hidden=true;error.hidden=true;redraw();
      };
      const commit=()=>{
        if (!range || composing || input.value===baseline) return true;
        try {
          const {state}=view;
          const fragment=parse(input.value,state);
          const from=range.from;
          const {tr,size}=replaceSourceBlock(state,from,range.size,fragment);
          range={from,size};baseline=input.value;
          applying=true;view.dispatch(tr);applying=false;
          error.hidden=true;position();return true;
        } catch(e) {applying=false;error.textContent=(e as Error).message;error.hidden=false;position();return false;}
      };
      const update=()=>{
        if (destroyed || applying || composing || view.composing) return;
        if (document.activeElement===input) {position();return;}
        if (!view.hasFocus()) {if (!commit()) {input.focus();return;}hide();return;}
        const block=currentSourceBlock(view.state);
        if (!block) {hide();return;}
        if (visible && range?.from===block.from) return;
        if (!commit()) {input.focus();return;}
        hide();
        if (suspended) {suspended=false;return;}
        const source=sourceOf(block.node,view.state);
        // Plain text already shows its source and keeps all native typing/IME rules.
        if (source===block.node.textContent) return;
        range={from:block.from,size:block.node.nodeSize};baseline=source;input.value=source;
        visible=true;layer.hidden=false;input.hidden=false;height=32;redraw();position();
        input.focus({preventScroll:true});input.setSelectionRange(input.value.length,input.value.length);
      };
      const schedule=()=>{if(scheduled)return;scheduled=true;queueMicrotask(()=>{scheduled=false;update();});};
      refresh=schedule;
      input.addEventListener('input',()=>{if(!composing)commit();position();});
      input.addEventListener('compositionstart',()=>{composing=true;});
      input.addEventListener('compositionend',()=>{composing=false;commit();position();});
      input.addEventListener('blur',()=>{if(composing)return;if(!commit()){queueMicrotask(()=>input.focus());return;}queueMicrotask(()=>{if(document.activeElement!==input)hide();});});
      input.addEventListener('keydown',event=>{
        if(event.isComposing || composing)return;
        if(event.key==='Escape') {event.preventDefault();if(!commit())return;suspended=true;hide();view.focus();return;}
        if(event.key==='Enter' && !event.shiftKey) {
          event.preventDefault();if(!commit())return;hide();view.focus();
          view.dom.dispatchEvent(new KeyboardEvent('keydown',{key:'Enter',code:'Enter',bubbles:true,cancelable:true}));schedule();return;
        }
        if((event.key==='ArrowUp' && input.selectionStart===0 && input.selectionEnd===0) || (event.key==='ArrowDown' && input.selectionStart===input.value.length && input.selectionEnd===input.value.length)) {
          event.preventDefault();if(!commit() || !range)return;
          const target=event.key==='ArrowUp'?range.from-1:range.from+range.size+1;
          hide();view.dispatch(view.state.tr.setSelection(TextSelection.near(view.state.doc.resolve(Math.max(0,Math.min(view.state.doc.content.size,target))),event.key==='ArrowUp'?-1:1)));view.focus();schedule();
        }
      });
      host.addEventListener('scroll',position,true);window.addEventListener('resize',position);
      const observer=new ResizeObserver(position);observer.observe(host);
      return {update:schedule,destroy(){destroyed=true;refresh=undefined;observer.disconnect();host.removeEventListener('scroll',position,true);window.removeEventListener('resize',position);layer.remove();}};
    },
  })]};
}
