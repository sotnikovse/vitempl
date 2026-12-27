import { describe, expect, test } from "vitest";
import { parse } from "vue/compiler-sfc";
import type { PropType, TemplateInfo } from "../../src/engine.ts";
import { askama } from "../../src/engines/askama.ts";

const components = new Map([
  ["Box", "partials/Box"],
  ["AppItem", "partials/AppItem"],
]);

interface Options {
  /** Шаблон — страница или фрагмент: его не оборачивает макрос */
  entry?: boolean;
  name?: string;
  templates?: Record<string, TemplateInfo>;
  propTypes?: Record<string, Record<string, PropType>>;
}

function generate(template: string, options: Options = {}) {
  const { descriptor } = parse(`<template>${template}</template>`, {
    templateParseOptions: { whitespace: "preserve" },
  });
  return askama().generate(descriptor.template!.ast!.children, {
    components,
    name: options.name ?? "pages/index",
    entry: options.entry ?? true,
    templates: new Map(Object.entries(options.templates ?? {})),
    propTypes: options.propTypes
      ? new Map(Object.entries(options.propTypes))
      : undefined,
  });
}

function code(template: string, options: Options = {}) {
  const { code, errors } = generate(template, options);
  expect(errors).toEqual([]);
  return code;
}

function messages(template: string, options: Options = {}) {
  return generate(template, options).errors.map((error) => error.message);
}

describe("askama", () => {
  test("выводит интерполяцию как путь к данным", () => {
    expect(code("<p>{{ user.name }}</p>")).toBe("<p>{{ user.name }}</p>");
  });

  test("оборачивает компонент в макрос с данными, которые он использует", () => {
    expect(code("<p>{{ title }}{{ user.name }}</p>", { entry: false })).toBe(
      "{% macro render(title, user) %}<p>{{ title }}{{ user.name }}</p>{% endmacro %}",
    );
  });

  test("не оборачивает в макрос страницу и фрагмент", () => {
    expect(code("<p>{{ title }}</p>")).toBe("<p>{{ title }}</p>");
  });

  test("переводит цепочку v-if/v-else-if/v-else", () => {
    expect(
      code('<a v-if="a"></a>\n<b v-else-if="b"></b>\n<i v-else></i>'),
    ).toBe(
      "{% if a %}<a></a>{% else if b %}<b></b>{% else %}<i></i>{% endif %}",
    );
  });

  test("переводит отрицание в условии", () => {
    expect(code('<p v-if="!admin">гость</p>')).toBe(
      "{% if !admin %}<p>гость</p>{% endif %}",
    );
  });

  test("связывает проверенное на null значение с именем", () => {
    expect(code('<p v-if="user != null">{{ user.name }}</p>')).toBe(
      "{% if let Some(user) = user %}<p>{{ user.name }}</p>{% endif %}",
    );
  });

  test("подставляет связанное имя вместо пути к значению", () => {
    expect(code('<p v-if="page.user != null">{{ page.user.name }}</p>')).toBe(
      "{% if let Some(user) = page.user %}<p>{{ user.name }}</p>{% endif %}",
    );
  });

  test("переводит проверку на отсутствие значения", () => {
    expect(code('<p v-if="user == null">гость</p>')).toBe(
      "{% if user.is_none() %}<p>гость</p>{% endif %}",
    );
  });

  test("переводит сравнение с литералом", () => {
    expect(code('<a v-if="page > 1">назад</a>')).toBe(
      "{% if page > 1 %}<a>назад</a>{% endif %}",
    );
  });

  test("переводит v-for, вторая переменная становится индексом", () => {
    expect(code('<li v-for="(item, i) in items">{{ i }}{{ item }}</li>')).toBe(
      "{% for item in items %}{% let i = loop.index0 %}<li>{{ i }}{{ item }}</li>{% endfor %}",
    );
  });

  test("вызывает компонент как макрос и импортирует его", () => {
    expect(
      code('<Box :items="list" />', {
        templates: { "partials/Box": { params: ["items"], hasSlot: false } },
      }),
    ).toBe(
      '{% import "partials/Box.html" as partials_box %}{{ partials_box::render(items=list) }}',
    );
  });

  test("передаёт содержимое компонента со слотом через call", () => {
    expect(
      code('<Box :items="list"><b>{{ title }}</b></Box>', {
        templates: { "partials/Box": { params: ["items"], hasSlot: true } },
      }),
    ).toBe(
      '{% import "partials/Box.html" as partials_box %}{% call partials_box::render(items=list) %}<b>{{ title }}</b>{% endcall %}',
    );
  });

  test("не передаёт компоненту данные, которые он не использует", () => {
    expect(
      code('<Box :items="list" :extra="title" />', {
        templates: { "partials/Box": { params: ["items"], hasSlot: false } },
      }),
    ).toBe(
      '{% import "partials/Box.html" as partials_box %}{{ partials_box::render(items=list) }}',
    );
  });

  test("сообщает о данных компонента, которые не переданы", () => {
    expect(
      messages("<Box />", {
        templates: { "partials/Box": { params: ["items"], hasSlot: false } },
      }),
    ).toEqual([
      'компонент <Box> обращается к данным "items", но они не переданы',
    ]);
  });

  test("превращает слот компонента в caller", () => {
    expect(code("<div><slot /></div>", { entry: false })).toBe(
      "{% macro render() %}<div>{{ caller() }}</div>{% endmacro %}",
    );
  });

  test("передаёт слот внешнего компонента во вложенный", () => {
    expect(
      code("<h2>{{ title }}</h2><Box><slot /></Box>", {
        entry: false,
        name: "Card",
        templates: { "partials/Box": { params: [], hasSlot: true } },
      }),
    ).toBe(
      '{% import "partials/Box.html" as partials_box %}{% macro render(title) %}{% let __slot_Card = caller %}<h2>{{ title }}</h2>{% call partials_box::render() %}{{ __slot_Card() }}{% endcall %}{% endmacro %}',
    );
  });

  test("разные компоненты в цепочке передают слот под разными именами", () => {
    const alias = (name: string) =>
      code("<Box><slot /></Box>", { entry: false, name }).match(
        /{% let (\w+) = caller %}/,
      )?.[1];
    expect(alias("cards/Item")).not.toBe(alias("cards_Item"));
  });

  test("сохраняет внешний слот один раз и не затеняет данные шаблона", () => {
    const result = code(
      '<Box><AppItem v-for="item in items"><template v-if="item.value != null"><slot /></template></AppItem><slot /></Box>{{ __slot_Card }}',
      { entry: false, name: "Card" },
    );
    expect(result).toContain("{% macro render(__slot_Card, items) %}");
    expect(result.match(/{% let __slot_Card_ = caller %}/g)).toHaveLength(1);
    expect(result.match(/{{ __slot_Card_\(\) }}/g)).toHaveLength(2);
  });

  test("запрещает слот на странице", () => {
    expect(messages("<div><slot /></div>")).toEqual([
      "слот поддерживается только в компоненте: страницу и фрагмент сервер рендерит целиком",
    ]);
  });

  test("запрещает компонент, который подключает сам себя", () => {
    expect(messages("<Box />", { entry: false, name: "partials/Box" })).toEqual(
      ["askama не поддерживает компонент, который подключает сам себя"],
    );
  });

  test("экранирует разделители шаблонизатора в тексте", () => {
    expect(code("<p>{% if %} и {# note #}</p>")).toBe(
      '<p>{{ "{%" }} if %} и {{ "{#" }} note #}</p>',
    );
  });

  test("переводит привязанные атрибуты и булев атрибут", () => {
    expect(
      code('<button :formaction="item.href" :disabled="item.done">да</button>'),
    ).toBe(
      '<button formaction="{{ item.href }}" {% if item.done %}disabled{% endif %}>да</button>',
    );
  });

  test("отделяет булев атрибут пробелом от предыдущего атрибута", () => {
    expect(
      code('<input type="checkbox" name="remember" :checked="saved" />'),
    ).toBe(
      '<input type="checkbox" name="remember" {% if saved %}checked{% endif %}>',
    );
  });

  test("передаёт null и undefined в props как None с типом prop", () => {
    const templates = {
      "partials/Box": { params: ["error", "count", "flag"], hasSlot: false },
    };
    const propTypes = {
      "partials/Box": {
        error: { type: "string", nullable: true },
        count: { type: "number", nullable: true },
        flag: { type: "boolean", nullable: true },
      },
    };
    expect(
      code('<Box :error="null" :count="undefined" :flag="null" />', {
        templates,
        propTypes,
      }),
    ).toBe(
      '{% import "partials/Box.html" as partials_box %}{{ partials_box::render(error=None::<String>, count=None::<i64>, flag=None::<bool>) }}',
    );
  });

  test("оборачивает значение в Some для prop, допускающего пустое", () => {
    const templates = {
      "partials/Box": { params: ["hint", "title"], hasSlot: false },
    };
    const propTypes = {
      "partials/Box": {
        hint: { type: "string" as const, nullable: true },
        title: { type: "string" as const, nullable: false },
      },
    };
    expect(
      code(`<Box hint="подсказка" :title="'заголовок'" />`, {
        templates,
        propTypes,
      }),
    ).toBe(
      '{% import "partials/Box.html" as partials_box %}{{ partials_box::render(hint=Some("подсказка"), title="заголовок") }}',
    );
  });

  test("сообщает, если тип prop для None неизвестен", () => {
    const templates = {
      "partials/Box": { params: ["items"], hasSlot: false },
    };
    expect(
      messages('<Box :items="null" />', {
        templates,
        propTypes: { "partials/Box": { items: { nullable: true } } },
      })[0],
    ).toContain("не может вывести тип «пусто»");
  });

  test("не сообщает об ошибке, если исходник компонента неизвестен", () => {
    const templates = {
      "partials/Box": { params: ["items"], hasSlot: false },
    };
    expect(messages('<Box :items="null" />', { templates })).toEqual([]);
  });

  test("не выводит атрибут, привязанный к prop со значением None", () => {
    const propTypes = {
      "pages/index": { value: { type: "string" as const, nullable: true } },
    };
    expect(code('<input :value="value" :name="name">', { propTypes })).toBe(
      '<input {% if let Some(value) = value %}value="{{ value }}"{% endif %} name="{{ name }}">',
    );
    // внутри проверки на null значение уже не пустое
    expect(
      code('<input v-if="value != null" :value="value">', { propTypes }),
    ).toBe(
      '{% if let Some(value) = value %}<input value="{{ value }}">{% endif %}',
    );
  });

  test("не принимает локальную переменную v-for за nullable prop", () => {
    const propTypes = {
      "pages/index": { value: { type: "string" as const, nullable: true } },
    };
    expect(
      code('<input v-for="value in values" :value="value">', { propTypes }),
    ).toBe('{% for value in values %}<input value="{{ value }}">{% endfor %}');
  });

  test("выводит атрибут со значением только при условии", () => {
    expect(
      code(
        `<a href="/" :aria-current="active == 'overview' ? 'page' : undefined">о</a>`,
      ),
    ).toBe(
      '<a href="/" {% if active == "overview" %}aria-current="page"{% endif %}>о</a>',
    );
    expect(code(`<a :aria-current="active ? null : 'page'">о</a>`)).toBe(
      '<a {% if !(active) %}aria-current="page"{% endif %}>о</a>',
    );
  });

  test("переводит объект в :class в условия", () => {
    expect(code('<i class="icon" :class="{ active: item.done }" />')).toBe(
      '<i class="icon {% if item.done %}active{% endif %}"></i>',
    );
  });
});
