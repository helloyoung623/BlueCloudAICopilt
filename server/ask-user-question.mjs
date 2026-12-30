import { isOtherOption } from '../src/app/chat/intent-options.mjs'

export const ASK_USER_QUESTION_TOOL = {
  type: 'function',
  function: {
    name: 'ask_user_question',
    description: '完成用户请求必须先澄清关键偏好或缺失信息时调用，例如查询天气时城市未知。不要猜测答案或仅在正文提问。一次集中提出相关问题，不要与其他工具并行调用。用户已说明的信息不要重复询问；无需澄清时直接完成任务。',
    parameters: {
      type: 'object',
      properties: {
        questions: {
          type: 'array',
          description: '一组需要用户回答的问题，最多 4 个。',
          minItems: 1,
          maxItems: 4,
          items: {
            type: 'object',
            properties: {
              title: { type: 'string', description: '清晰的问题或需要确认的事项。' },
              type: { type: 'string', enum: ['single', 'multiple', 'text'], description: '单个选择用 single；多个选择或用户可同时勾选多个候选答案时用 multiple。候选项逐个放进 options，不能用逗号把候选堆在标题或 text 输入里；仅无法确定合理候选或确实需要自由描述时用 text。查询天气缺城市时用 single 提供几个城市并允许其他。' },
              options: { type: 'array', items: { type: 'string' }, minItems: 1, maxItems: 5, description: '单选或多选的候选答案，不包括其他；连同其他最多 5 个选项，允许其他时最多提供 4 个候选答案。' },
              allowOther: { type: 'boolean', description: '选项题是否允许填写其他答案；其他也占用一个选项名额。' },
            },
            required: ['title', 'type'],
          },
        },
      },
      required: ['questions'],
    },
  },
}

export function plainClarificationQuestion(text) {
  const question = typeof text === 'string' ? text.trim() : ''
  if (question.length > 200 || /[\n！!]/.test(question)) return null
  const asks = /^(?:请问|(?:您|你)(?:想|希望|需要|要|打算))[^。？?]+[？?]$/.test(question)
  const requests = /^(?:请告诉我|请提供|请补充|能否告知|能否告诉我)[^。？?]+[。？?]?$/.test(question)
  if (!asks && !requests) return null
  if (!/(?:哪个|哪些|哪一|哪里|哪儿|什么|何时|多少|几[点天月年个]|具体|谁|哪位|城市|地点)/.test(question)) return null
  return question
}

export function questionChoiceType(question) {
  if(question?.type !== 'text' || !Array.isArray(question.options) || !question.options.some(o=>typeof o==='string'&&o.trim()))return question?.type
  // The model explicitly returned candidates. Respect a clearly multi-select
  // question even if it incorrectly labelled the schema as text; don't parse
  // arbitrary commas in open-ended user input.
  if(/多选|多个|多项|哪些|哪几|选择.{0,6}几|select multiple|choose multiple/i.test(question.title??''))return 'multiple'
  if(/单选|选一个|选一项|哪个|哪一|哪座|哪种|choose one|select one/i.test(question.title??''))return 'single'
  return 'text'
}
export function parseQuestionGroup(raw) {
  const data = typeof raw === 'string' ? JSON.parse(raw) : raw
  if (!data || !Array.isArray(data.questions) || data.questions.length < 1 || data.questions.length > 4) {
    throw new Error('确认问题数量必须为 1 至 4 个')
  }
  return data.questions.map((question, index) => {
    const title = typeof question?.title === 'string' ? question.title.trim() : ''
    if (!title || title.length > 200 || !['single', 'multiple', 'text'].includes(question.type)) {
      throw new Error('确认问题的标题或类型无效')
    }
    if (question.allowOther !== undefined && typeof question.allowOther !== 'boolean') {
      throw new Error('确认问题的其他选项无效')
    }
    const type=questionChoiceType(question)
    if (type === 'text') return { id: String(index), title, type: 'text', options: [], allowOther: false }
    if (!Array.isArray(question.options) || question.options.length < 1 || question.options.length > 5) {
      throw new Error('确认问题的选项数量必须为 1 至 5 个（包括其他）')
    }
    const options = question.options.map(option => typeof option === 'string' ? option.trim() : '')
    if (options.some(option => !option || option.length > 100) || new Set(options).size !== options.length) {
      throw new Error('确认问题的选项无效或重复')
    }
    const regularOptions = options.filter(option => !isOtherOption(option))
    const allowOther = question.allowOther === true || regularOptions.length !== options.length
    if (regularOptions.length + Number(allowOther) > 5) {
      throw new Error('确认问题的选项数量必须为 1 至 5 个（包括其他）')
    }
    return { id: String(index), title, type, options: regularOptions, allowOther }
  })
}

export function prepareQuestionGroup(raw, userText = '') {
  return parseQuestionGroup(raw).map(question => {
    const weather = /天气|气温|温度|预报|下雨|降雨|带伞/.test(`${userText}\n${question.title}`)
    const asksLocation = /(?:哪个|哪座|哪一|什么|所在|具体|查询的).{0,8}(?:城市|地点|地区|位置)|(?:城市|地点|地区|位置)(?:是|在|为)?(?:哪里|哪儿|哪个|哪一|什么|[？?])/.test(question.title)
    if (question.type !== 'text' || !weather || !asksLocation) return question
    return { ...question, type: 'single', options: ['北京', '上海', '广州', '深圳'], allowOther: true }
  })
}
