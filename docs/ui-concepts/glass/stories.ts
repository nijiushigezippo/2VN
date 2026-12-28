import { parseNovelText, detectEncoding, decodeText, isChapterLine } from '../../../src/shared/novel-parser';
import { safeSplitOffsets } from '../../../src/shared/reading-pages';
import { NOVEL_MAX_FILE_SIZE_BYTES } from '../../../src/shared/constants';

export interface Story {
  title: string;
  subtitle: string;
  cover: number;
  chapters: { name: string; start: number }[];
  pages: { text: string; chapter: number }[];
  page: number;
  liked: boolean;
}

// The built-in shorts use the same chapter detection and page splitting as local text.
export function story(title: string, cover: number, text: string, subtitle = '', page = -1, liked = false): Story {
  const novel = parseNovelText(text, title, 'utf-8');
  const chapters: Story['chapters'] = [], pages: Story['pages'] = [];
  for (const ch of novel.chapters) {
    const start = pages.length;
    for (let n = ch.paragraphStartIdx; n < ch.paragraphEndIdx; n++) {
      const line = novel.paragraphs[n].text.trim();
      if (!line || (n === ch.paragraphStartIdx && line === ch.title && isChapterLine(line))) continue;
      for (const part of safeSplitOffsets(line, 72)) {
        pages.push({ text: line.slice(part.start, part.end), chapter: chapters.length });
      }
    }
    if (pages.length > start) chapters.push({ name: ch.title, start });
  }
  if (!pages.length) throw new Error('没有找到可以阅读的正文。');
  return { title, subtitle, cover, chapters, pages, page, liked };
}

export async function readFile(file: File) {
  if (file.size > NOVEL_MAX_FILE_SIZE_BYTES) throw new Error('请选择 10 MB 以内的 TXT 文件。');
  const data = new Uint8Array(await file.arrayBuffer());
  return decodeText(data, detectEncoding(data));
}

export const samples = [
  story('雨巷初遇', 0, `第一章　旧伞铺
我在柳桥尽头开了一间修伞铺。铺子小得只能放下一张桌子，雨一大，等伞的人就要挤到檐下。
入梅那天，一位姑娘送来一把红伞。伞面完好，只缺了伞柄上一小块木头。
她说，修好之前，千万别撑开。
第二章　檐下听雨
我把灯芯拨亮了些。那块缺口的形状，恰好和我颈间的木坠一样。
雨落在青石板上。隔着一层薄薄的水雾，我又看见了那柄红伞。
“想起来了吗？”她站在桥头，轻轻转了一下伞柄。
第三章　伞中春
伞面一旋，檐下的雨珠便倒着飞回了天上。街边那棵老柳，忽然矮了半截。
我看见年轻的父亲坐在门前，正教两个孩子削一把木伞柄。
他把剩下的一小片木头捡起来，系上红绳，挂在了我的脖子上。
第四章　归来
“那天你说，等你学会了修伞，就把它还给我。”
我解下木坠，轻轻按进伞柄。那一道缝隙严丝合缝，连木纹都接在了一起。
她将伞朝我这边偏了偏。这一次，我们一起走过了柳桥。`, 'A Rendezvous in the Rain', 4, true),
  story('山海之间', 1, `第一章　向海的风
离开小镇七年，我第一次听见有人在电台里叫我的小名。
“今天是灯塔最后一次值班。海风向南，适合回家。”
我赶上了下午两点的渡船。
第二章　守塔人
登塔的一百零七码台阶，我闭着眼都能走完。这次却多出一级。
是只木头箱子。父亲把它搁在门口，歪歪扭扭地写着我的名字。
箱子里整齐码着七盘磁带，每一盘都是我生日那天的潮声。
第三章　灯火
我推开门，父亲正对着话筒念天气预报。他指了指一旁空着的椅子。
我戴上耳机。风从山背后涌来，海面铺满碎银。
“这里是岬角电台。”我试着说，“明天见。”`, 'Where Mountains Meet the Sea', 6),
  story('雾隐森林', 2, `第一章　白鹿
林间的雾散了些。溪水对岸，一头白鹿静静望着我，角上挂着一封信。
信封上有我的笔迹，邮戳上的日期却是明天。
“千万别过河。”信上只有这么一句话。
第二章　倒影
我弯下腰，发现水里的自己已经走到了对岸。她正踮起脚，把一封信挂上鹿角。
她回过头，冲我摇了摇手。
我立刻往后退了一步。脚下的石桥轰然落进水里。
第三章　回信
天亮时，我又在林边看见了那头鹿。它身后跟着一个背着书包的孩子。
孩子朝河那边跑去。我抽出一张信纸，在膝头匆匆写下五个字。
这次，我知道该把信交给谁了。`, 'The Hidden Forest', 1),
  story('长夜列车', 3, `第一章　无名站
整节车厢都睡着了。只有我听见广播里念出了那个早已从地图上消失的站名。
玻璃窗上，倒映着一座亮灯的小站。站台上放着一把小提琴。
列车没有减速。那把琴却在下一秒，出现在我对面的空座上。
第二章　夜曲
琴盒里有一张泛黄的车票。座位号是十七，和我的一模一样。
我认得琴弓上那朵刻歪了的花。那年赶车太急，我把它和一整个夏天一起落在了站台。
手指生疏地搭上琴弦。列车越过长桥，星光在湖面碎成一片。
第三章　下一站
第一小节刚刚拉完，隔壁车厢便传来钢琴声，稳稳地接住了下一个音。
我们隔着一扇门，合奏了整整一夜。
天亮时，乘务员推门而入。“两位，该下车了。”`, 'Midnight Express', 5, true),
  story('沙海古城', 4, `第一章　风起
向导说，城门只在落日时分开一次。我们已经在这片沙丘上等了三天。
第四天，风向变了。沙粒擦过残墙，发出一阵低沉的笛声。
墙下渐渐露出了半截石阶。
第二章　城门
石阶通向一面空荡荡的墙，墙上嵌着一只铜制的耳朵。
向导卸下水囊，对着它唱起了故乡的歌。远处的驼铃一齐安静下来。
歌声停住时，墙后传来一声乡音浓重的问候。
第三章　故乡
“回来啦？”门后有人替我们牵住骆驼。街上炊烟袅袅，卖杏的小贩才刚刚收摊。
向导笑着把最后一点水浇在门口的树下。
我这才发现，他行囊里那些沉甸甸的小包，装的全是种子。`, 'City of Sand'),
  story('雪线以北', 5, `第一章　山的来信
最后一班邮车在山脚抛了锚。我把红围巾绕了两圈，背起邮包往上走。
今天只剩一封信，收信地址是雪线以北，第一盏灯。
天快黑了，连脚印都快被新雪盖住。
第二章　微光
翻过山脊，我看见了那一点橙光。一个头发花白的女人举着煤油灯，在风里等我。
她拆信时，指尖一直在抖。一张画从信封里掉了出来。
纸上歪歪扭扭地画着一座雪山，山顶点了一颗橙色的星星。
第三章　回程
“我的小孙女问，星星是怎么点亮的。”
我们在灯下写了半夜的回信。第二天，她把灯提到了窗前。
我走出很远，回头看时，白茫茫的山腰上，果然亮着一颗星星。`, 'Beyond the Snowline', 8),
];

export function chapterIndex(book: Story) {
  return book.pages[Math.max(0, book.page)].chapter;
}

export function progress(book: Story) {
  return book.page === book.pages.length - 1 ? 100 : Math.min(99, Math.round((book.page + 1) / book.pages.length * 100));
}

export function action(book: Story) {
  return book.page < 0 ? '开始故事' : progress(book) === 100 ? '重新阅读' : '继续故事';
}
