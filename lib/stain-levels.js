/* Global, zero-intercept gain on decoded, untagged 8-bit RGB codes. No auto-levels. */
(function(global) {
  'use strict';
  function apply(bytes, percent) {
    if (!Number.isSafeInteger(percent) || percent<100 || bytes.length%4) throw new Error('Invalid gain or RGBA plane');
    const lut=Array.from({length:256},(_,n)=>Math.floor((n*percent+50)/100));
    for (let i=0; i<bytes.length; i+=4) {
      if (bytes[i+3]!==255) throw new Error('Unexpected alpha');
      for (let c=i; c<i+3; c++) {
        const out=lut[bytes[c]];
        if (out>=255) throw new Error('Out of range. Display original.');
        bytes[c]=out;
      }
    }
    return bytes;
  }
  const presets = Object.freeze({
 "ba2001f672a293a506245299454525896a0d4c30547bd248a2c2297c5a10836a": [ 768, 718, 140],
 "dc4e2e1129a40caff474f2073d784cfb3e7f3fe08a8a442991a3a0d4d0cc0d88": [ 1020, 738, 140],
 "8f92afa3b2660882740c00c05ce50d9cfbe0da58bd4a384941a1b9f70a022169": [ 1266, 688, 140],
 "3005b9f4d3b82a63d76f80de5d991d4e9640c53bddcfa7fbd991ec48363fae9b": [ 1266, 724, 140],
 "3f182ca7e426aa54ed13bab8229cb3eb7cd453ece7efcf3b2072f73af9c740a4": [ 1266, 823, 140],
 "d2801d835bc34f24714b9376da773c28bb494ae07e64a46e63afc3ad7c5753d4": [ 1239, 760, 140],
 "a0a92eb407f7a0664d92daf3046972c1d19404315d13c1c9be22b8763d22ba00": [ 1239, 827, 140],
 "6af5b6f78704371d39c658572e12500115cfa51eb40c198881c48ef4ef6ac9ec": [ 1324, 794, 140],
 "386e181de2e91b8784e6833b2365ceca100249252bed10fb9b29e236981bbc5c": [ 1324, 908, 140],
 "9fbe19028b49be18fd549e655ac2e5785865cff674e3fbd353aaf64e12c82449": [ 1185, 819, 140],
 "5382cbf6742cb4a07c09b9bdcca0a71c1cf314cfb7719704937445d73a3f1747": [ 1185, 950, 140],
 "ef61cace961268c1390274dfc8d89100b62db133e47ee0fb05326b7357c138b7": [ 1213, 853, 140],
 "bc8d0d8944c7d4cba484b6fd1d742fb3d35d370c6776f1d85a950f2a4dd3cf53": [ 1213, 896, 140],
 "44c7464fe008db97069431771c2e6632cae46309b4b04d58029ba17a9daae80a": [ 1240, 848, 140],
 "084bd2dbb0dbe304d5e3ee919db4d5b8bca96dd33a140e04f9353ea1e5cd573c": [ 1240, 999, 140],
 "9d127309238dec2845ca960975b3c958252ac758794686260b5b1b6585437369": [ 1246, 864, 140],
 "3cba9b29542bd607d4c528f3c0324b8b428ea10ba1fe02e45c9d4bfbd58fcaad": [ 1246, 851, 140],
 "9f504390449abb6c23e076050567c5aff5b289e1253caaec9e3842ba88f5cd64": [ 1239, 826, 140],
 "f252cfb4cd99f6fab9d6da0501f47cb4ebf58d60f40ffc0ea4abce99e29a9608": [ 1239, 845, 140],
 "0e9bc07b8619fae27bb026eb8c6d3575ee9eb32e9ce5b87b9d0670e4985758cc": [ 1240, 827, 140],
 "1f4591eac90adc6b118fc0deb277be7cbfb3bca20cf4eca41b1edad6c2ffbe2c": [ 1240, 824, 140],
 "0819304b8fc6fa9e75dba0809d7bcb48e90ff3d184bb8c02fbc71516b132bfe3": [ 1377, 817, 140],
 "52f707eaa218a74b24593010e785f95efe903a6c42b1f17feeb31c506ec7a9dc": [ 1377, 901, 140],
 "40be3ee43907b19ec9cbc93bbe47fc12a7482a998c398ed7aea21ea63f5add93": [ 1352, 797, 140],
 "66becc890adc8943fae508f25d755d7904ffcd975cb0eb88b21a3e7b606b3a13": [ 1352, 833, 140],
 "cb20bb36100d5aaf0ca90e32e6bc45a0a1fa42d204d00db2335326c924150095": [ 1351, 767, 140],
 "3318760097ca74ae31afd5eb7cfbccaf5ba380a566c77a83a9b072463fbd4c57": [ 1351, 826, 140],
 "10527e8d323b8045fe194002f20647a29348ca1f412d2f9477536d81f8609db1": [ 1352, 775, 140],
 "bf54cc2a8ca19404bb517bb25f17fa79dbe8c548bc1cb19aed064fe273262a77": [ 1352, 769, 140],
 "c77f8a9325e782d3fd649929003496e3398daa07947f8d60b1b0beb64df8ba70": [ 1380, 771, 140],
 "48bec3c70ad48bb1cb3e8e48750e87ffb90999b4e7b51b6ce4e4c33843485b1d": [ 1380, 720, 140],
 "eb29b8ddb9f5c23b284b7418aba2f72041603f413348ef416f9bf0af51f3efcb": [ 1380, 787, 140],
 "03a8de9c5ccf1c2726cb7c25fae9074b95a331e5968ff3d860eab42b9a2d0246": [ 1519, 700, 140],
 "7f20368acecf0c7a488faf8821c190a96a2f83bf7c1a07b2b304c6cf54f1345a": [ 761, 793, 140],
 "1aa937846f89244ee9fc0293ddb2ab5fe8b6fbe349037fa095120bee9b0969ae": [ 879, 636, 140],
 "02f2ae22cce95e48021c18b723a1b019b088b44cd9f7044ac9440a5f3342096f": [ 633, 723, 140],
 "db15e374ff7b2e40fa19ef9474ee87e1b5b7b922cebe785aa0a8acb03f0817f0": [ 891, 662, 140],
 "803c74f654f4eaa06b7b621876fff52fb8d33c590f7188f35d982b9e4dabba54": [ 654, 486, 140],
 "5d1994d6cc3d5d34eb150f5dceab44c5ac9cdeb81296c46c76f58b5420f16d66": [ 654, 510, 140],
 "af476a35613548bd81411d65c15c5743f71b0e053540be2f8b81e9529cdc33e2": [ 654, 530, 140],
 "3187b97dd589479e25c8fc3ff5fa6ddd8b7148d2a2640c114ed83c5c10049885": [ 827, 687, 125],
 "b16dccfdef7a98e211c619b9b91c0a35ba255bea071cd19d0e794621261067b4": [ 970, 687, 125],
 "21899236d2e02d3c7a4262a9326ad8b1f1e69787a043bc08db8167b12e0b25a7": [ 1296, 674, 125],
 "75899203378892057cd530ea34cc5027da9b54bacc6a7ea1347cd6436d6705d3": [ 1296, 719, 125],
 "b70f58395292afbcd458437229a176f0cdd10e18b2e40fee2d9427577aaa6753": [ 1296, 799, 125],
 "bf22af3103dba85c55eb85edf1acf2a51293eb816d330bf37a015f4077316e27": [ 1294, 761, 125],
 "f59397f278566597b71b158cf137d4152884f3f1aa4d587334cec74c64153cc6": [ 1294, 872, 125],
 "fdd5d9bf55636b417091ee91541ef61aeaaebbe54955927389dc9fc4d17d311a": [ 1295, 787, 125],
 "71e9173564b6127d0dc412ca05b840c52300aebaff9bd8cdd02bed5c6f0c4e64": [ 1295, 904, 125],
 "2d9dd0869ca27a854c4e8469c46f7e420cfe09ed777e0fbc583f0e22470a5673": [ 1297, 822, 125],
 "de55adf9a496f5fbc7a4adaa447184816486a1ecade77d22bb6a03c9bb8b307e": [ 1297, 910, 125],
 "0ab0e30dbf8ec247ba7b47668b5252a974f06592e464e6fdf7bdd9cd41c59af4": [ 1296, 843, 125],
 "2f747f9f08f0dfe527d406d592e8d8f686615d20279c029965c223a3d59d1e68": [ 1296, 867, 125],
 "4e2d000487824c0727d735b2c43205b6dd84c323ae1264feef980a43c46240e8": [ 1295, 862, 125],
 "868755e1f7ba15936e07e712d07917bf82e0c196fd971dffbf2d32c9cc639d58": [ 1295, 886, 125],
 "015f7f247a8d90000afa1cde84b157c4afbc10a086426f8483911261ef11a5f2": [ 1185, 844, 125],
 "269147a48c40093228ca6620913b6869ebe608a93145ac06e14fb966c5a9ff13": [ 1185, 825, 125],
 "2a46bd4f9ec8e5f1777b6b41452e0698c43937c962c29ab067606f0cda94a02b": [ 1279, 829, 125],
 "3f0dd8492bac879fcaa73402a5902f04d74155c2007548f1f924a933e866f830": [ 1279, 836, 125],
 "472a69e11918ccf7363eaf60b348cd04e2fcf2a30e5ebeb732a532e213a35ecb": [ 1268, 847, 125],
 "1ef59c42150a11541c52b19df62baa8b5e2a26855b50c4d9c254ccdd8547b695": [ 1268, 845, 125],
 "a1d054723ebac8c9870a6cb17ab06097b18bf0380b67899b0e2acea1b71fa7e9": [ 1297, 856, 125],
 "171e8ac9b93004dfd8d2e5310ba672ca68e024299dd51f31959f6a8a00c2e99d": [ 1297, 874, 125],
 "fd416ebed231b0b2ad597c0952c51378a0cf9d0976e64571af28b560be2706f6": [ 1295, 800, 125],
 "b5a91939587e29fd2bf89fb12970abb7c9376be35635cebf1f0f997d826bef66": [ 1295, 877, 125],
 "061ad63a11df6d6065c15a3fa01a51c053243b1d9c666821543056b6bce83628": [ 1352, 764, 125],
 "476e29a2a251438b61e9a5af7469c8d716764a961afa36883d0f6f29ad1084e1": [ 1352, 829, 125],
 "b86cc2bdc3e6f268697c28fc833e5528ab84de7f361321ac5dabca8a40671973": [ 1354, 789, 125],
 "ad6715438cf2f6d870734d7eb479dcbdbd7868c1ad64d62a7ad25c0389cba62c": [ 1354, 815, 125],
 "0f389ae131b2d74d74ad36288686b7142cdc24269baad25dfd4e78b1735a3d50": [ 1355, 725, 125],
 "126db192a53b12322f5d34dcd4f3c8d6616f406daca5f5b798de92db0c41ccad": [ 1355, 700, 125],
 "020504ae657af2ec32ecd670debd8d332048dbdefd52f5170184433b9ad493b8": [ 1355, 769, 125],
 "0424faf33c3d19abf8e739e351d5c05bdbd6146e33e0979a130a51f8715932c1": [ 1354, 700, 125],
 "8b877003b6e81181577e29c558c8a3eb2bcd6f5fabfdaca003a5e85231ff9fd2": [ 780, 727, 125],
 "e2c2ec1fa2316b26cbebbd3dc181d220accf6a9bc6d957fddcb942b4ee5338a7": [ 700, 714, 125],
 "4d845492c98d846ae5dcc50f471a82582b2cb400477f630c2e6b387c317cc457": [ 643, 618, 125],
 "f2a08c4b8e9ffea4c87e2353a010d2881d20d286a293294c21cc3da96e47c07b": [ 633, 630, 125],
 "eacd5f1eddbaa875974f419401661f974e2a02f398a861eb253551ea00e3e3e4": [ 715, 489, 125],
 "73cbb118c9a988a57f02cb48626735da3ae34f4ffbf1224e83140844a438273b": [ 715, 497, 125],
 "828f0d03485bef2212031d9a0f4e5e47c293915232c18d2738dcf8779d88ff72": [ 715, 503, 125]
});
  const label = n => '×'+(n/100).toFixed(2);
  function enabled() {
    try {return sessionStorage.getItem('set3:reference:linear:v1')!=='off'} catch {return true;}
  }
  function remember(on) { try {sessionStorage.setItem('set3:reference:linear:v1', on?'on':'off')} catch {} }
  async function present(project,key,image) {
    if (!global.SectionDisplay?.isSet3?.(project) || !key?.startsWith('IMMUNO_')) return null;
    const width=image.naturalWidth, height=image.naturalHeight;
    if (!width || !height || width*height>4000000) return null;
    try {
      const canvas=document.createElement('canvas');canvas.width=width;canvas.height=height;
      const ctx=canvas.getContext('2d',{colorSpace:'srgb',willReadFrequently:true});
      ctx.drawImage(image,0,0);
      const rgba=ctx.getImageData(0,0,width,height);
      const digest=Array.from(new Uint8Array(await global.crypto.subtle.digest('SHA-256',rgba.data)), x=>x.toString(16).padStart(2,'0')).join('');
      const rule=presets[digest];
      if(!rule || width!==rule[0] || height!==rule[1]) return null;
      apply(rgba.data,rule[2]);ctx.putImageData(rgba,0,0);
      return {canvas,percent:rule[2],label:label(rule[2]),name:'O18_Cor_'+String(project.atlas.sectionNumber).padStart(3,'0')+'_'+(rule[2]===140?'AChE':'Nissl')+'_linear_'+rule[2]+'.png'};
    } catch(e) {console.warn('染色画像の照合・変換を行えないため元表示を使用します。',e);return null;}
  }
  const api=Object.freeze({apply,present,remember,enabled,label});
  if(typeof module!=='undefined') module.exports=api;
  else global.StainLevels=api;
})(typeof window!=='undefined'?window:globalThis);
