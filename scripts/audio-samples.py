"""Generate local Portuguese neural narration samples. No book generation without voice approval."""
import pathlib,json,time,numpy as np
import mlx.core as mx
import soundfile as sf
from mlx_audio.tts.utils import load_model
ROOT=pathlib.Path(__file__).resolve().parents[1];OUT=ROOT/'data/audio/samples';OUT.mkdir(parents=True,exist_ok=True)
TEXT='A porta estava aberta, mas ninguém se atrevia a entrar. Clara respirou fundo. — Você tem certeza de que foi aqui? — perguntou. Do outro lado da rua, o velho sorriu. — Certeza? Não. Mas algumas histórias começam justamente quando a certeza acaba. Ela olhou o relógio. Ainda havia tempo. Talvez pouco. Talvez o bastante para mudar tudo.'
def save(name,model_id,voice,values,sr,elapsed):
 a=np.concatenate([np.asarray(v.audio).reshape(-1) for v in values]);sf.write(OUT/(name+'.wav'),a,sr,subtype='PCM_16');peak=float(np.max(np.abs(a)));duration=len(a)/sr
 (OUT/(name+'.json')).write_text(json.dumps({'id':name,'model':model_id,'voice':voice,'text':TEXT,'language':'pt-BR','duration':duration,'sampleRate':sr,'generationSeconds':elapsed,'peak':peak,'approved':False,'qualityStatus':'Amostra pendente de avaliação auditiva'},ensure_ascii=False,indent=2)+'\n');print(name,duration,elapsed,peak,flush=True)
mx.random.seed(42)
model_id='mlx-community/Kokoro-82M-bf16';t=time.time();model=load_model(model_id)
values=list(model.generate(text=TEXT,voice='pf_dora',lang_code='p',speed=1.0));save('kokoro-dora',model_id,'pf_dora',values,values[0].sample_rate,time.time()-t)
del model,values;mx.clear_cache()
model_id='mlx-community/Qwen3-TTS-12Hz-1.7B-VoiceDesign-8bit';t=time.time();model=load_model(model_id)
values=list(model.generate_voice_design(text=TEXT,language='Portuguese',instruct='A warm Brazilian Portuguese female literary audiobook narrator, clear articulation, natural conversational prosody, varied pace and restrained emotion. Distinguish dialogue subtly, pause at punctuation, build gentle suspense without shouting or theatrical exaggeration. No background music.',temperature=0.6,max_tokens=2500));save('qwen-narrativa',model_id,'Descrição de narradora literária brasileira',values,values[0].sample_rate,time.time()-t)
