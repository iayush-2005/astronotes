"""Builds the stand-in for all-MiniLM-L6-v2 that the QA suite serves in place of Hugging Face.

Same file layout and formats as Xenova/all-MiniLM-L6-v2 (config.json, tokenizer.json,
tokenizer_config.json, onnx/model_quantized.onnx), so the app's real pipeline runs: the worker,
transformers.js, ONNX Runtime Web from public/ort/, the tokenizer, mean pooling and the ranking.
Only the "knowledge" is fake: each word's vector is set by hand from a few topics, so that
"red planet" lands near Mars and "space station crew" near the ISS. Real quality is checked with the
real model by `make ai-check`.

Run:  python3 qa/make_test_model.py   (needs: pip install onnx)
"""
import hashlib, json, pathlib, numpy as np, onnx
from onnx import helper, TensorProto, numpy_helper

OUT = pathlib.Path(__file__).parent / 'fixtures' / 'ai-model'
DIM = 16
TOPICS = {
    0: 'planet planets mars red venus jupiter saturn uranus neptune mercury moon moons phobos deimos rings giant gas atmosphere volcano olympus titan rocky dust storm',
    1: 'space station iss crew astronaut astronauts rocket spacecraft orbit orbits launch capsule dragon soyuz isro gaganyaan artemis orion mission lander rover chandrayaan spaceflight',
    2: 'telescope telescopes eyepiece eyepieces lens barlow mirror magnification aperture focal dobsonian reflector mount collimate binoculars',
    3: 'food rice coffee bread lentils groceries cook recipe dinner shop buy',
    4: 'law laws kepler ellipse elliptical period distance sun motion equal areas third harmonic',
}
SPECIAL = ['[PAD]', '[UNK]', '[CLS]', '[SEP]', '[MASK]']
FILLER = 'the a is with and of to in on for its it are was this that has have about near what which notes note see look'

def vec_for(word):
    v = np.zeros(DIM, np.float32)
    for t, ws in TOPICS.items():
        if word in ws.split(): v[t] = 1.0
    h = hashlib.sha256(word.encode()).digest()
    noise = (np.frombuffer(h[:DIM], np.uint8).astype(np.float32) / 255.0 - 0.5) * 0.25
    v[5:] += noise[5:]                               # a little of its own, so words differ
    if not v[:5].any(): v[5:] *= 0.6                 # words without a topic carry little meaning
    return v

def main():
    words = sorted({w for ws in TOPICS.values() for w in ws.split()} | set(FILLER.split()))
    vocab = SPECIAL + words + [f'##{c}' for c in 'abcdefghijklmnopqrstuvwxyz0123456789'] + list('abcdefghijklmnopqrstuvwxyz0123456789')
    vocab = list(dict.fromkeys(vocab))
    ids = {w: i for i, w in enumerate(vocab)}
    E = np.zeros((len(vocab), DIM), np.float32)
    for w, i in ids.items():
        if w in SPECIAL: continue
        E[i] = vec_for(w) if not w.startswith('##') and len(w) > 1 else vec_for(w) * 0.05
    OUT.joinpath('onnx').mkdir(parents=True, exist_ok=True)

    # last_hidden_state = Gather(E, input_ids): a word-vector "model"; the pipeline mean-pools and normalises it.
    graph = helper.make_graph(
        [helper.make_node('Gather', ['E', 'input_ids'], ['last_hidden_state'], axis=0)], 'astronotes_test_model',
        [helper.make_tensor_value_info(n, TensorProto.INT64, ['batch', 'seq']) for n in ('input_ids', 'attention_mask', 'token_type_ids')],
        [helper.make_tensor_value_info('last_hidden_state', TensorProto.FLOAT, ['batch', 'seq', DIM])],
        [numpy_helper.from_array(E, 'E')])
    model = helper.make_model(graph, opset_imports=[helper.make_opsetid('', 13)], producer_name='astronotes-qa')
    model.ir_version = 8
    onnx.checker.check_model(model)
    onnx.save(model, OUT / 'onnx' / 'model_quantized.onnx')

    # tokenizer.json in the Hugging Face tokenizers format, as in all-MiniLM-L6-v2's own file.
    spec = lambda t: {'SpecialToken': {'id': t, 'type_id': 0}}
    (OUT / 'tokenizer.json').write_text(json.dumps({
        'version': '1.0', 'truncation': None, 'padding': None,
        'added_tokens': [{'id': ids[t], 'content': t, 'single_word': False, 'lstrip': False, 'rstrip': False, 'normalized': False, 'special': True} for t in SPECIAL],
        'normalizer': {'type': 'BertNormalizer', 'clean_text': True, 'handle_chinese_chars': True, 'strip_accents': None, 'lowercase': True},
        'pre_tokenizer': {'type': 'BertPreTokenizer'},
        'post_processor': {'type': 'TemplateProcessing',
            'single': [spec('[CLS]'), {'Sequence': {'id': 'A', 'type_id': 0}}, spec('[SEP]')],
            'pair': [spec('[CLS]'), {'Sequence': {'id': 'A', 'type_id': 0}}, spec('[SEP]'), {'Sequence': {'id': 'B', 'type_id': 1}}, {'SpecialToken': {'id': '[SEP]', 'type_id': 1}}],
            'special_tokens': {t: {'id': t, 'ids': [ids[t]], 'tokens': [t]} for t in ('[CLS]', '[SEP]')}},
        'decoder': {'type': 'WordPiece', 'prefix': '##', 'cleanup': True},
        'model': {'type': 'WordPiece', 'unk_token': '[UNK]', 'continuing_subword_prefix': '##', 'max_input_chars_per_word': 100, 'vocab': ids},
    }, indent=1))
    (OUT / 'tokenizer_config.json').write_text(json.dumps({
        'tokenizer_class': 'BertTokenizer', 'do_lower_case': True, 'model_max_length': 512, 'clean_up_tokenization_spaces': True,
        'cls_token': '[CLS]', 'sep_token': '[SEP]', 'pad_token': '[PAD]', 'unk_token': '[UNK]', 'mask_token': '[MASK]'}, indent=1))
    (OUT / 'config.json').write_text(json.dumps({
        'model_type': 'bert', 'architectures': ['BertModel'], 'hidden_size': DIM, 'num_attention_heads': 1, 'num_hidden_layers': 1,
        'intermediate_size': DIM, 'vocab_size': len(vocab), 'max_position_embeddings': 512, 'type_vocab_size': 2, 'pad_token_id': 0}, indent=1))
    print(f'test model: {len(vocab)} word pieces, {DIM} dimensions, in {OUT}')

if __name__ == '__main__':
    main()
