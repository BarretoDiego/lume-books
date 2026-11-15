"""Generate a small, resumable audio buffer from an approved voice profile."""
import os,sys,json
if os.environ.get('BIBLIOTECA_AUDIO_ENGINE')=='speaches':
 from audio_speaches import run
 run(json.load(open(sys.argv[1])))
 sys.exit(0)
import sys,json,pathlib,time,subprocess,numpy as np
import soundfile as sf
import mlx.core as mx
from mlx_audio.tts.utils import load_model
from audio_alignment import align_audio, VERSION
job=json.load(open(sys.argv[1]));folder=pathlib.Path(job['folder']);voice=job['voice']
if job.get('alignmentOnly'):model=None
elif voice=='kokoro-dora':model=load_model('mlx-community/Kokoro-82M-bf16')
elif voice=='qwen-narrativa':model=load_model('mlx-community/Qwen3-TTS-12Hz-1.7B-VoiceDesign-8bit')
else:raise ValueError('Unknown voice')
for segment in job['segments']:
 index=segment['index'];dest=folder/(str(index)+'.m4a');meta=folder/(str(index)+'.json')
 if dest.exists() and meta.exists():
  payload=json.load(open(meta))
  if payload.get('alignmentVersion')!=VERSION:
   try:payload.update(align_audio(dest,segment['text'],payload['duration']))
   except Exception as error:payload.update({'timing':'segment','alignmentError':str(error)[-200:]})
   tmp=meta.with_suffix('.json.tmp');tmp.write_text(json.dumps(payload)+'\n');tmp.replace(meta)
  continue
 if job.get('alignmentOnly'):continue
 mx.random.seed(42)
 text=segment['text']
 if voice=='kokoro-dora':results=list(model.generate(text=text,voice='pf_dora',lang_code='p',speed=1.0))
 else:results=list(model.generate_voice_design(text=text,language='Portuguese',instruct='A warm Brazilian Portuguese female literary audiobook narrator, clear articulation, natural conversational prosody, varied pace and restrained emotion. Distinguish dialogue subtly, pause at punctuation, build gentle suspense without shouting. No music.',temperature=.6,max_tokens=1800))
 samples=np.concatenate([np.asarray(r.audio).reshape(-1) for r in results]);sr=results[0].sample_rate;duration=len(samples)/sr
 if not np.isfinite(samples).all() or duration<.15:raise ValueError('Invalid audio samples')
 clipping=float(np.mean(np.abs(samples)>=.999))
 if clipping>.001:raise ValueError('Audio clipping exceeds quality threshold')
 wav=folder/(str(index)+'.wav');sf.write(wav,samples,sr,subtype='PCM_16')
 temp=folder/(str(index)+'.part.m4a');subprocess.run([os.environ.get('BIBLIOTECA_FFMPEG','/opt/homebrew/bin/ffmpeg'),'-hide_banner','-loglevel','error','-y','-i',str(wav),'-c:a','aac','-b:a','96k','-movflags','+faststart',str(temp)],check=True);temp.replace(dest);wav.unlink()
 payload={'duration':duration,'sampleRate':sr,'voice':voice,'clippingRatio':clipping,'generatedAt':time.strftime('%Y-%m-%dT%H:%M:%SZ',time.gmtime())}
 try:payload.update(align_audio(dest,text,duration))
 except Exception as error:payload.update({'timing':'segment','alignmentError':str(error)[-200:]})
 tmp=meta.with_suffix('.json.tmp');tmp.write_text(json.dumps(payload)+'\n');tmp.replace(meta)
 print(index,duration,flush=True)
