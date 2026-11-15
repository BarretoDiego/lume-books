"""Map measured speech timestamps to original text; never replace book text with ASR output."""
import difflib,re,unicodedata
VERSION=1
def normalized(word):
 return ''.join(c for c in unicodedata.normalize('NFKD',word.lower()) if not unicodedata.combining(c))
def match_words(text, speech_words, duration):
 original=list(re.finditer(r"\w+(?:['’\-]\w+)*",text,re.UNICODE));observed=[]
 for word in speech_words:
  tokens=list(re.finditer(r"\w+(?:['’\-]\w+)*",word.get('word',''),re.UNICODE))
  if len(tokens)==1:observed.append({**word,'key':normalized(tokens[0].group())})
 matcher=difflib.SequenceMatcher(None,[normalized(w.group()) for w in original],[w['key'] for w in observed],autojunk=False);result=[]
 for block in matcher.get_matching_blocks():
  for offset in range(block.size):
   a,b=original[block.a+offset],observed[block.b+offset];start=max(0,float(b['start']));end=min(duration,float(b['end']))
   if end>start:result.append({'start':round(start,3),'end':round(end,3),'from':len(text[:a.start()].encode('utf-16-le'))//2,'to':len(text[:a.end()].encode('utf-16-le'))//2})
 coverage=len(result)/max(1,len(original))
 return {'alignmentVersion':VERSION,'alignmentCoverage':round(coverage,3),'timing':'word' if coverage>=.8 else 'segment','words':result if coverage>=.8 else []}
def align_audio(file,text,duration):
 import mlx_whisper
 result=mlx_whisper.transcribe(str(file),path_or_hf_repo='mlx-community/whisper-small-mlx',language='pt',word_timestamps=True,verbose=False)
 words=[word for segment in result.get('segments',[]) for word in segment.get('words',[])]
 return match_words(text,words,duration)
