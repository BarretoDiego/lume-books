import unittest
from audio_alignment import match_words
class AlignmentTests(unittest.TestCase):
 def test_offsets_preserve_accents_and_punctuation(self):
  text='Olá, você lê aqui.';words=[{'word':w,'start':i,'end':i+.7} for i,w in enumerate(['Ola','voce','le','aqui'])];result=match_words(text,words,5)
  self.assertEqual(result['timing'],'word');self.assertEqual([text[w['from']:w['to']] for w in result['words']],['Olá','você','lê','aqui']);self.assertEqual(result['alignmentCoverage'],1)
 def test_mismatches_are_not_invented_as_word_timings(self):
  result=match_words('A casa estava muito silenciosa.',[{'word':'pão','start':0,'end':1}],2);self.assertEqual(result['words'],[]);self.assertEqual(result['timing'],'segment')
 def test_out_of_bounds_timestamps_are_clamped(self):
  result=match_words('Olá',[{'word':'Olá','start':-.2,'end':10}],2);self.assertEqual(result['words'][0],{'start':0,'end':2,'from':0,'to':3})
 def test_offsets_use_javascript_utf16_after_emoji(self):
  result=match_words('😀 Olá',[{'word':'Olá','start':0,'end':1}],2);self.assertEqual(result['words'][0]['from'],3);self.assertEqual(result['words'][0]['to'],6)
if __name__=='__main__':unittest.main()
