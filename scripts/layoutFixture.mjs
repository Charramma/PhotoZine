import { randomUUID } from 'node:crypto'

/**
 * 版面视觉稿用的页序列夹具（开发期工具）。
 *
 * 自动排版是 T7 的活儿，视觉稿评审不能等它，所以这里**手工**按模板的版式各排一页。
 * 夹具只产文档数据（`pages` 与照片的显示尺寸），渲染走的仍是应用自己的版面实现，
 * 不存在"评审稿专用的一套排版代码"（AGENTS.md §2.2、总体设计稿 §4.1）。
 *
 * `patternId`、槽位数与文字块 `key` 必须与 `resources/templates/editorial-white.json` 对齐，
 * 对不上的页只会得到一张空页，页数与图片断言会把它暴露出来，不靠肉眼发现。
 */

/** 版式选图用的样本形状：横、竖、方、超长竖、横幅五种比例，覆盖模板 `accept` 声明的区间 */
export const SAMPLE_SHAPES = [
  { file: '峡湾-0612.jpg', width: 1800, height: 806, hue: 208 },
  { file: '灯塔 02.jpg', width: 700, height: 1650, hue: 32 },
  { file: '50%麦田.jpg', width: 1600, height: 1000, hue: 84 },
  { file: '街角-下午.jpg', width: 1200, height: 1200, hue: 0 },
  { file: '梯子.jpg', width: 640, height: 1500, hue: 268 },
  { file: '港口吊臂.jpg', width: 1500, height: 938, hue: 190 },
  { file: '胡杨-倒而不烂.jpg', width: 460, height: 1090, hue: 46 },
  { file: '雪线以上.jpg', width: 1700, height: 1063, hue: 220 }
]

/** 描述文本：中英混排、软换行、粗体与斜体、右对齐段，以及一批必须进子集的字 */
const DESCRIPTIONS = [
  [
    { runs: [{ text: '清早的雾从水面浮起来，' }, { text: '船还没动', bold: true }, { text: '，只有桨把光打碎。' }] },
    { runs: [{ text: 'Fog over the inlet, 06:12.', italic: true }] }
  ],
  [
    {
      runs: [
        { text: '台阶是后来砌的，塔身一直是原来那块石头。' },
        { text: '我在这儿站了很久，久到影子从西边转到了东边。', breakBefore: true },
        { text: '有些东西不需要被解释，它站在那里就够了。' }
      ]
    },
    { align: 'right', runs: [{ text: '——记于第四日' }] }
  ],
  [{ runs: [{ text: '麦茬还留着，风把云推着走。远处那排树是去年秋天栽的，现在比人高了。' }] }],
  [
    { runs: [{ text: '路口有一家不挂牌的铺子，老板只在下午三点开门。' }] },
    { runs: [{ text: '他说话很慢，做事也慢，但每一样都齐整。', breakBefore: true }] }
  ],
  [{ runs: [{ text: '梯子靠在墙上，没人承认是自己搬来的。' }] }],
  [
    {
      runs: [
        { text: '港口的吊臂停在半空，' },
        { text: '像一句没说完的话', italic: true },
        { text: '。集装箱上有盐渍，摸上去粗粗的。' }
      ]
    }
  ],
  [
    { runs: [{ text: '胡杨活着的时候一站三百年，死了以后立三百年，倒下去再躺三百年。' }] },
    {
      runs: [
        { text: '这三百年里它把水分抽干，把自己变成木头里最硬的那部分。', breakBefore: true },
        { text: '当地人叫它「生而千年不死」，' },
        { text: '其实那是讹传', bold: true },
        { text: '，真正少见的是它倒下来还不烂。' }
      ]
    }
  ],
  [{ runs: [{ text: '雪线以上没有别的颜色，白到眼睛找不到边界。' }] }]
]

/** 照片项：`fileName` 保留用户给的写法（含中文、空格与 `%`），派生文件一律按 id 命名 */
export function fixturePhoto(index, takenAt) {
  const shape = SAMPLE_SHAPES[index % SAMPLE_SHAPES.length]
  return {
    id: randomUUID(),
    fileName: shape.file,
    sourcePath: null,
    bytes: 0,
    hash: '0'.repeat(64),
    takenAt,
    camera: '夹具样本',
    displayWidth: shape.width,
    displayHeight: shape.height,
    encodedWidth: shape.width,
    encodedHeight: shape.height,
    orientation: 1,
    aspect: shape.width / shape.height,
    description: sampleDescription(index)
  }
}

/** 按序号取一段夹具描述：冒烟只需要给导入进来的照片补上描述，不需要重造照片项 */
export function sampleDescription(index) {
  return { blocks: DESCRIPTIONS[index % DESCRIPTIONS.length] }
}

const slot = (photoId) => ({ photoId, focus: { x: 0.5, y: 0.5 } })
const description = (key, photoId) => ({ key, kind: 'photo-description', photoId })

/**
 * 六个版式各一页：封面、整页大图侧栏、上下双图、一大二小、并排竖图、长文独占。
 * 槽位顺序与文字块的 `photoId` 按模板里 `binding.slotIndex` 的语义配好。
 */
export function fixturePages(ids) {
  const at = (order) => ids[order % ids.length]
  return [
    {
      id: randomUUID(),
      patternId: 'cover-full',
      locked: true,
      slots: [slot(at(0))],
      texts: [
        { key: 'title', kind: 'meta', metaField: 'name' },
        { key: 'dek', kind: 'meta', metaField: 'subtitle' }
      ]
    },
    {
      id: randomUUID(),
      patternId: 'hero-side',
      locked: false,
      slots: [slot(at(6))],
      texts: [description('body', at(6))]
    },
    {
      id: randomUUID(),
      patternId: 'pair-stack',
      locked: false,
      slots: [slot(at(2)), slot(at(5))],
      texts: [description('caption-1', at(2)), description('caption-2', at(5))]
    },
    {
      id: randomUUID(),
      patternId: 'trio',
      locked: false,
      slots: [slot(at(7)), slot(at(3)), slot(at(4))],
      texts: [description('body', at(7))]
    },
    {
      id: randomUUID(),
      patternId: 'tall-pair',
      locked: false,
      slots: [slot(at(1)), slot(at(4))],
      texts: [description('body', at(1)), description('caption', at(4))]
    },
    {
      id: randomUUID(),
      patternId: 'essay',
      locked: false,
      slots: [slot(at(0))],
      texts: [description('body', at(0))]
    }
  ]
}
