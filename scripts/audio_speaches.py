"""Portable Kokoro backend. The approved model/voice stay Kokoro 82M / pf_dora."""
import os,json,pathlib,subprocess,time
import requests,numpy as np,soundfile as sf
from audio_alignment import match_words,VERSION

def endpoint():return os.environ.get('BIBLIOTECA_SPEACHES_URL','http://127.0.0.1:8010').rstrip('/')
def align_speaches(file,text,duration):
 with open(file,'rb') as stream:
  response=requests.post(endpoint()+'/v1/audio/transcriptions',files={'file':(pathlib.Path(file).name,stream,'audio/mp4')},data={'model':os.environ.get('BIBLIOTECA_TRANSCRIPTION_MODEL','deepdml/faster-whisper-large-v3-turbo-ct2'),'language':'pt','response_format':'verbose_json','timestamp_granularities[]':'word'},timeout=240)
 response.raise_for_status();result=response.json();words=result.get('words') or [w for s in (result.get('segments') or []) for w in (s.get('words') or [])];return match_words(text,words,duration)
def run(job):
 folder=pathlib.Path(job['folder']);folder.mkdir(parents=True,exist_ok=True)
 if job['voice']!='kokoro-dora':raise ValueError('Qwen continua experimental e não é gerada neste servidor. Use Kokoro · Dora.')
 for segment in job['segments']:
  target=folder/(str(segment['index'])+'.m4a');meta=target.with_suffix('.json')
  if target.exists() and meta.exists():
   payload=json.loads(meta.read_text())
   if payload.get('alignmentVersion')==VERSION:continue
  elif job.get('alignmentOnly'):continue
  else:
   response=requests.post(endpoint()+'/v1/audio/speech',json={'model':'speaches-ai/Kokoro-82M-v1.0-ONNX','input':segment['text'],'voice':'pf_dora','response_format':'wav','speed':1.0},timeout=240);response.raise_for_status()
   wav=target.with_suffix('.wav');wav.write_bytes(response.content);samples,sr=sf.read(wav);duration=len(samples)/sr
   clipping=float(np.mean(np.abs(samples)>=.999))
   if not np.isfinite(samples).all() or duration<.15 or clipping>.001:raise ValueError('O áudio não passou na verificação de duração/amostras/clipping.')
   temp=target.with_suffix('.part.m4a');subprocess.run([os.environ.get('BIBLIOTECA_FFMPEG','ffmpeg'),'-hide_banner','-loglevel','error','-y','-i',str(wav),'-c:a','aac','-b:a','96k','-movflags','+faststart',str(temp)],check=True);temp.replace(target);wav.unlink()
   payload={'duration':duration,'sampleRate':sr,'voice':job['voice'],'clippingRatio':clipping,'generatedAt':time.strftime('%Y-%m-%dT%H:%M:%SZ',time.gmtime()),'engine':'speaches-kokoro-onnx'}
  try:payload.update(align_speaches(target,segment['text'],payload['duration']));payload.pop('alignmentError',None)
  except Exception as error:payload.update({'timing':'segment','alignmentError':str(error)[-200:]})
  tmp=meta.with_suffix('.json.tmp');tmp.write_text(json.dumps(payload)+'\n');tmp.replace(meta);print(segment['index'],payload['duration'],payload.get('alignmentCoverage'),flush=True)
