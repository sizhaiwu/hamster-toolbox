package main

// Only these settings may be overridden by a player. Model, resource and
// access policy remain controlled by the host. "chinese" is the legacy
// persisted value for translation-only mode.
type captionView struct {
	Language, Target, Display         string
	Size, Color, Background, Position string
}

type captionChoice [3]string // stable ID, Chinese, English
type captionField struct {
	Key, Label, English string
	Choices             []captionChoice
}

// Languages common to the bundled speech and translation vocabularies.
var captionLanguages = []captionChoice{
	{"zh", "中文", "Chinese"},
	{"en", "英语", "English"},
	{"ja", "日语", "Japanese"},
	{"ko", "韩语", "Korean"},
	{"es", "西班牙语", "Spanish"},
	{"fr", "法语", "French"},
	{"de", "德语", "German"},
	{"ru", "俄语", "Russian"},
	{"pt", "葡萄牙语", "Portuguese"},
	{"it", "意大利语", "Italian"},
	{"ar", "阿拉伯语", "Arabic"},
	{"hi", "印地语", "Hindi"},
	{"th", "泰语", "Thai"},
	{"vi", "越南语", "Vietnamese"},
	{"id", "印度尼西亚语", "Indonesian"},
	{"tr", "土耳其语", "Turkish"},
	{"uk", "乌克兰语", "Ukrainian"},
	{"af", "南非荷兰语", "Afrikaans"},
	{"am", "阿姆哈拉语", "Amharic"},
	{"az", "阿塞拜疆语", "Azerbaijani"},
	{"ba", "巴什基尔语", "Bashkir"},
	{"be", "白俄罗斯语", "Belarusian"},
	{"bg", "保加利亚语", "Bulgarian"},
	{"bn", "孟加拉语", "Bangla"},
	{"br", "布列塔尼语", "Breton"},
	{"bs", "波斯尼亚语", "Bosnian"},
	{"ca", "加泰罗尼亚语", "Catalan"},
	{"cs", "捷克语", "Czech"},
	{"cy", "威尔士语", "Welsh"},
	{"da", "丹麦语", "Danish"},
	{"el", "希腊语", "Greek"},
	{"et", "爱沙尼亚语", "Estonian"},
	{"fa", "波斯语", "Persian"},
	{"fi", "芬兰语", "Finnish"},
	{"gl", "加利西亚语", "Galician"},
	{"gu", "古吉拉特语", "Gujarati"},
	{"ha", "豪萨语", "Hausa"},
	{"he", "希伯来语", "Hebrew"},
	{"hr", "克罗地亚语", "Croatian"},
	{"ht", "海地克里奥尔语", "Haitian Creole"},
	{"hu", "匈牙利语", "Hungarian"},
	{"hy", "亚美尼亚语", "Armenian"},
	{"is", "冰岛语", "Icelandic"},
	{"ka", "格鲁吉亚语", "Georgian"},
	{"kk", "哈萨克语", "Kazakh"},
	{"km", "高棉语", "Khmer"},
	{"kn", "卡纳达语", "Kannada"},
	{"lb", "卢森堡语", "Luxembourgish"},
	{"ln", "林加拉语", "Lingala"},
	{"lo", "老挝语", "Lao"},
	{"lt", "立陶宛语", "Lithuanian"},
	{"lv", "拉脱维亚语", "Latvian"},
	{"mg", "马拉加斯语", "Malagasy"},
	{"mk", "马其顿语", "Macedonian"},
	{"ml", "马拉雅拉姆语", "Malayalam"},
	{"mn", "蒙古语", "Mongolian"},
	{"mr", "马拉地语", "Marathi"},
	{"ms", "马来语", "Malay"},
	{"my", "缅甸语", "Burmese"},
	{"ne", "尼泊尔语", "Nepali"},
	{"nl", "荷兰语", "Dutch"},
	{"no", "挪威语", "Norwegian"},
	{"oc", "奥克语", "Occitan"},
	{"pa", "旁遮普语", "Punjabi"},
	{"pl", "波兰语", "Polish"},
	{"ps", "普什图语", "Pashto"},
	{"ro", "罗马尼亚语", "Romanian"},
	{"sd", "信德语", "Sindhi"},
	{"si", "僧伽罗语", "Sinhala"},
	{"sk", "斯洛伐克语", "Slovak"},
	{"sl", "斯洛文尼亚语", "Slovenian"},
	{"so", "索马里语", "Somali"},
	{"sq", "阿尔巴尼亚语", "Albanian"},
	{"sr", "塞尔维亚语", "Serbian"},
	{"su", "巽他语", "Sundanese"},
	{"sv", "瑞典语", "Swedish"},
	{"sw", "斯瓦希里语", "Swahili"},
	{"ta", "泰米尔语", "Tamil"},
	{"tl", "菲律宾语", "Filipino"},
	{"ur", "乌尔都语", "Urdu"},
	{"uz", "乌兹别克语", "Uzbek"},
	{"yi", "意第绪语", "Yiddish"},
	{"yo", "约鲁巴语", "Yoruba"},
}

var captionFields = []captionField{
	{"Language", "对白语言", "Speech", append([]captionChoice{{"", "自动检测", "Auto"}}, captionLanguages...)},
	{"Target", "字幕语言", "Translate to", captionLanguages},
	{"Display", "字幕显示", "Display", []captionChoice{{"chinese", "仅译文", "Translation"}, {"both", "译文和原文", "Bilingual"}, {"original", "仅原文", "Original"}}},
	{"Size", "字号", "Text size", []captionChoice{{"100", "100%", "100%"}, {"80", "80%", "80%"}, {"125", "125%", "125%"}, {"150", "150%", "150%"}}},
	{"Color", "文字颜色", "Text color", []captionChoice{{"white", "白色", "White"}, {"yellow", "浅黄", "Yellow"}, {"cyan", "浅蓝", "Cyan"}}},
	{"Background", "文字背景", "Background", []captionChoice{{"shadow", "描边", "Outline"}, {"dark", "半透明黑底", "Dark"}, {"none", "无", "None"}}},
	{"Position", "显示位置", "Position", []captionChoice{{"bottom", "底部", "Bottom"}, {"middle", "居中", "Middle"}, {"top", "顶部", "Top"}}},
}

func (v *captionView) defaults() {
	if v.Target == "" {
		v.Target = "zh"
	}
	if v.Size == "" {
		v.Size = "100"
	}
	if v.Color == "" {
		v.Color = "white"
	}
	if v.Background == "" {
		v.Background = "shadow"
	}
	if v.Position == "" {
		v.Position = "bottom"
	}
}

func (v captionView) valid() bool {
	values := [...]string{v.Language, v.Target, v.Display, v.Size, v.Color, v.Background, v.Position}
fields:
	for i, field := range captionFields {
		for _, c := range field.Choices {
			if c[0] == values[i] {
				continue fields
			}
		}
		return false
	}
	return true
}
