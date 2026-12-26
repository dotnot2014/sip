/**
 * [INPUT]: Rust 提供 UTF-8 短文本和向量缓冲区。
 * [OUTPUT]: 返回系统句向量维数。无本机模型时返回零。
 * [POS]: 仅供会话检索。串行访问系统模型。无网络请求。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
#import <NaturalLanguage/NaturalLanguage.h>

size_t sip_sentence_vector(const char *bytes, size_t count, float *out, size_t capacity) {
    @autoreleasepool {
        if (@available(macOS 11.0, *)) {
            NSString *text = [[NSString alloc] initWithBytes:bytes length:count encoding:NSUTF8StringEncoding];
            if (!text.length) return 0;
            @synchronized ([NLEmbedding class]) {
                NLLanguage lang = [NLLanguageRecognizer dominantLanguageForString:text];
                if (!lang) return 0;
                static NSCache<NSString *, NLEmbedding *> *models;
                if (!models) {
                    models = [NSCache new];
                    models.countLimit = 4;
                }
                NLEmbedding *model = [models objectForKey:lang];
                if (!model) {
                    model = [NLEmbedding sentenceEmbeddingForLanguage:lang];
                    if (model) [models setObject:model forKey:lang];
                }
                if (model.dimension && model.dimension <= capacity && [model getVector:out forString:text])
                    return model.dimension;
            }
        }
        return 0;
    }
}
