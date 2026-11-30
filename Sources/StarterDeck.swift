import Foundation

enum StarterDeck {
    static let books = [
        ("窓辺の朝", "朝、窓を開けると、庭の葉に雨の粒が残っていた。私は傘を玄関に置き、歩いて図書館へ向かった。"),
        ("A page before breakfast", "Every morning I begin a new page in my notebook. Today I noticed an ephemeral patch of sunlight on the kitchen wall. By the time I had found a pencil, it was gone.")
    ]
    // Word, pronunciation, annotated spelling, accent or level, part of speech, meaning,
    // original example, translation and labelled inflected forms.
    static let japanese = [
        ["歩く","あるく","歩[ある]く","②","五段","步行","朝は駅まで<b>歩く</b>。","早上步行到车站。","て形=歩いて|ない形=歩かない"],
        ["読む","よむ","読[よ]む","①","五段","阅读","昼休みに詩を<b>読む</b>。","午休时读诗。","て形=読んで|可能形=読める"],
        ["書く","かく","書[か]く","①","五段","书写","手帳に住所を<b>書く</b>。","把地址写在手账上。","て形=書いて|ない形=書かない"],
        ["待つ","まつ","待[ま]つ","①","五段","等待","木陰で友達を<b>待つ</b>。","在树荫下等朋友。","て形=待って|ない形=待たない"],
        ["見る","みる","見[み]る","①","一段","看","窓から海を<b>見る</b>。","从窗户看海。","て形=見て|ない形=見ない"],
        ["開ける","あける","開[あ]ける","⓪","一段","打开","風を入れるために窓を<b>開ける</b>。","打开窗户让风吹进来。","て形=開けて|ない形=開けない"],
        ["食べる","たべる","食[た]べる","②","一段","吃","庭でお弁当を<b>食べる</b>。","在院子里吃便当。","て形=食べて|ない形=食べない"],
        ["散歩する","さんぽする","散歩[さんぽ]する","⓪","サ变","散步","夕方、川沿いを<b>散歩する</b>。","傍晚沿河散步。","て形=散歩して|ない形=散歩しない"],
        ["勉強する","べんきょうする","勉強[べんきょう]する","⓪","サ变","学习","毎週ここで英語を<b>勉強する</b>。","每周在这里学英语。","て形=勉強して|ない形=勉強しない"],
        ["青い","あおい","青[あお]い","②","い形容词","蓝色的","<b>青い</b>布を机に広げた。","把蓝布铺在桌子上。","否定=青くない|过去=青かった"],
        ["近い","ちかい","近[ちか]い","②","い形容词","近的","港は宿から<b>近い</b>。","港口离旅馆很近。","否定=近くない|过去=近かった"],
        ["静か","しずか","静[しず]か","①","な形容词","安静","雨の日は通りが<b>静か</b>だ。","下雨天街道很安静。","过去=静かだった"],
        ["便利","べんり","便利[べんり]","①","な形容词","方便","この小さな棚は<b>便利</b>だ。","这个小架子很方便。","过去=便利だった"],
        ["窓","まど","窓[まど]","①","名词","窗户","<b>窓</b>に小鳥が来た。","小鸟来到窗前。",""],
        ["庭","にわ","庭[にわ]","⓪","名词","庭院","<b>庭</b>で豆を育てている。","在院子里种豆子。",""],
        ["雲","くも","雲[くも]","①","名词","云","白い<b>雲</b>が東へ流れる。","白云向东飘去。",""]
    ]
    static let english = [
        ["ephemeral","/ɪˈfemərəl/","","C1","adj.","短暂的","We photographed the <b>ephemeral</b> glow before dawn.","我们在黎明前用照片记录下那短暂的微光。","副词=ephemerally|名词=ephemerality"],
        ["begin","/bɪˈɡɪn/","","A1","v.","开始","We <b>begin</b> each lesson with a question.","每节课我们先提一个问题。","过去式=began|过去分词=begun|三单=begins"],
        ["color","/ˈkʌlər/","","A1","n.","颜色","Choose a <b>color</b> for the notebook cover.","给笔记本封面选一种颜色。","复数=colors"],
        ["observe","/əbˈzɜːrv/","","B2","v.","观察","We <b>observe</b> the birds from a quiet corner.","我们在安静的角落观察鸟儿。","名词=observation|过去式=observed"],
        ["derive","/dɪˈraɪv/","","B2","v.","得出；源于","The students <b>derive</b> a rule from three examples.","学生从三个例子中得出规律。","名词=derivation|过去式=derived"],
        ["retain","/rɪˈteɪn/","","B2","v.","保留","Clay walls <b>retain</b> heat after sunset.","日落后泥墙仍能保温。","名词=retention"],
        ["seek","/siːk/","","B2","v.","寻求","The hikers <b>seek</b> shelter in a small cave.","徒步者在小山洞中寻找庇护。","过去式=sought|过去分词=sought"],
        ["choose","/tʃuːz/","","A1","v.","选择","Please <b>choose</b> a seat by the window.","请选一个靠窗的座位。","过去式=chose|过去分词=chosen"],
        ["evidence","/ˈevɪdəns/","","B2","n.","证据","The notes provide <b>evidence</b> of early trade.","笔记为早期贸易提供了证据。","形容词=evident"],
        ["precise","/prɪˈsaɪs/","","B2","adj.","精确的","A <b>precise</b> sketch helped us rebuild the frame.","精确的草图帮助我们重建框架。","名词=precision|副词=precisely"],
        ["adapt","/əˈdæpt/","","B2","v.","适应；改编","Seeds must <b>adapt</b> to the dry climate.","种子必须适应干燥的气候。","名词=adaptation"],
        ["take part","/teɪk pɑːrt/","","A2","phr.","参加","Neighbors <b>take part</b> in the weekend market.","邻居们参加周末集市。","过去式=took part|过去分词=taken part"]
    ]

    static func cards(_ lang: String) -> [Row] {
        (lang == "en" ? english : japanese).enumerated().map { index, v in
            var examples: [Row] = [["type":"", "kanji":v[6], "meaning":v[7],
                                    "furigana":lang == "ja" ? v[6].replacingOccurrences(of: v[0], with: v[2]) : ""]]
            for form in v[8].split(separator: "|") {
                let parts = form.components(separatedBy: "=")
                examples.append(["type":"変", "label":parts[0], "kanji":parts[1], "meaning":parts[0]])
            }
            return ["word":v[0], "reading":v[1], "furigana":v[2], "pitch":v[3], "pos":v[4], "meaning":v[5],
                    "variants": v[0] == "color" ? "colour" : "", "examples":examples, "lang":lang, "freqOrder":index+1]
        }
    }

    static func seed(_ db: Database) throws {
        for (index, lang) in ["ja", "en"].enumerated() {
            let id = "starter-" + lang
            try db.insertDeck(id, title: "Kotoba " + (lang == "ja" ? "日语" : "英语") + "体验词书",
                              group: "体验词书", lang: lang, order: index)
            for var card in cards(lang) {
                card["deckId"] = id
                _ = try db.mergeCard(card, origin: nil, inDeck: id)
            }
        }
    }
}
