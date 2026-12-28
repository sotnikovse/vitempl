import { describe, expect, test } from "vitest";
import { parse } from "vue/compiler-sfc";
import type { PropType, TemplateInfo } from "../../src/engine.ts";
import { jinja } from "../../src/engines/jinja.ts";

const components = new Map([["Box", "partials/Box"]]);

interface Options {
  entry?: boolean;
  name?: string;
  templates?: Record<string, TemplateInfo>;
  propTypes?: Record<string, Record<string, PropType>>;
}

function generate(template: string, options: Options = {}) {
  const { descriptor } = parse(`<template>${template}</template>`, {
    templateParseOptions: { whitespace: "preserve" },
  });
  return jinja().generate(descriptor.template!.ast!.children, {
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

describe("jinja", () => {
  test("переводит цепочку v-if/v-else-if/v-else в if/elif/else", () => {
    expect(
      code('<a v-if="a"></a>\n<b v-else-if="b"></b>\n<i v-else></i>'),
    ).toBe("{% if a %}<a></a>{% elif b %}<b></b>{% else %}<i></i>{% endif %}");
  });

  test("переводит отрицание в условии", () => {
    expect(code('<p v-if="!admin">гость</p>')).toBe(
      "{% if not admin %}<p>гость</p>{% endif %}",
    );
  });

  test("проверяет наличие значения, не переименовывая его", () => {
    expect(code('<p v-if="user != null">{{ user.name }}</p>')).toBe(
      "{% if user is not none %}<p>{{ user.name }}</p>{% endif %}",
    );
  });

  test("переводит проверку на отсутствие значения", () => {
    expect(code('<p v-if="user == null">гость</p>')).toBe(
      "{% if user is none %}<p>гость</p>{% endif %}",
    );
  });

  test("объявляет индекс v-for через set", () => {
    expect(code('<li v-for="(item, i) in items">{{ i }}</li>')).toBe(
      "{% for item in items %}{% set i = loop.index0 %}<li>{{ i }}</li>{% endfor %}",
    );
  });

  test("вызывает макрос компонента через точку", () => {
    expect(
      code('<Box :items="list" />', {
        templates: { "partials/Box": { params: ["items"], hasSlot: false } },
      }),
    ).toBe(
      '{% import "partials/Box.html" as partials_box %}{{ partials_box.render(items=list) }}',
    );
  });

  test("передаёт слот внешнего компонента во вложенный", () => {
    expect(code("<Box><slot /></Box>", { entry: false, name: "Card" })).toBe(
      '{% import "partials/Box.html" as partials_box %}{% macro render() %}{% set __slot_Card = caller %}{% call partials_box.render() %}{{ __slot_Card() }}{% endcall %}{% endmacro %}',
    );
  });

  test("передаёт null и undefined в props как пустое значение", () => {
    const templates = {
      "partials/Box": { params: ["error", "hint"], hasSlot: false },
    };
    expect(code('<Box :error="null" :hint="undefined" />', { templates })).toBe(
      '{% import "partials/Box.html" as partials_box %}{{ partials_box.render(error=none, hint=none) }}',
    );
  });

  test("выводит атрибут со значением только при условии", () => {
    expect(
      code(`<a :aria-current="active == 'overview' ? 'page' : null">о</a>`),
    ).toBe(
      '<a {% if active == "overview" %}aria-current="page"{% endif %}>о</a>',
    );
    expect(code(`<a :aria-current="active ? undefined : 'page'">о</a>`)).toBe(
      '<a {% if not (active) %}aria-current="page"{% endif %}>о</a>',
    );
  });

  test("не выводит атрибут, привязанный к prop со значением none", () => {
    const propTypes = {
      "pages/index": { value: { type: "string" as const, nullable: true } },
    };
    expect(code('<input :value="value" :name="name">', { propTypes })).toBe(
      '<input {% if value is not none %}value="{{ value }}"{% endif %} name="{{ name }}">',
    );
  });

  test("разрешает компоненту подключать сам себя", () => {
    expect(
      code('<Box :items="item.children" />', {
        entry: false,
        name: "partials/Box",
        templates: { "partials/Box": { params: ["items"], hasSlot: false } },
      }),
    ).toBe(
      "{% macro render(item) %}{{ render(items=item.children) }}{% endmacro %}",
    );
  });
});
