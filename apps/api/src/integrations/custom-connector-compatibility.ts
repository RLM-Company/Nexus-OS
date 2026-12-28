import type { compileCustomConnectorDraft } from "./custom-connector-draft.js";

type Draft = ReturnType<typeof compileCustomConnectorDraft>;

/** Repeated on the server when saving. An unresolved auth requirement stays
 * review-only, but dropping even one operation would change the owner's intent. */
export function connectorImportError(draft: Draft) {
  if (!draft.operations.length) return "CUSTOM_EMPTY_DRAFT";
  if (draft.skipped.length) return "CUSTOM_PARTIAL_DRAFT";
  return null;
}

// Only compiler-generated codes, schema keywords and safe identifiers may be
// shown. Never include a rejected value, example, auth name, $ref or exception.
const fixes = {
  CUSTOM_RECORD_MAPPING_INVALID: [
    "Не удалось определить поле идентификатора записи.",
    "Укажите параметр пути и два коротких пути к ID, например data.id и result.id. Привязка доступна только для POST с JSON без параметров."
  ],
  CUSTOM_RECORD_READER_MISSING: [
    "Нет однозначного маршрута сверки созданной записи.",
    "Проверьте, что есть один GET с указанным параметром пути и без других аргументов. У POST и GET должны совпадать требования к авторизации."
  ],
  CUSTOM_UNSUPPORTED_METHOD: [
    "Метод HTTP не поддерживается.",
    "Оставьте в спецификации только операции GET, POST, PUT, PATCH или DELETE."
  ],
  CUSTOM_UNSUPPORTED_PATH: [
    "Шаблон пути не поддерживается.",
    "Укажите относительный путь от / без строки запроса, переходов между каталогами и повторяющихся параметров."
  ],
  CUSTOM_OPERATION_SERVER_OVERRIDE: [
    "Для пути или операции задан отдельный сервер.",
    "Импортируйте операции одного сервера отдельно и укажите его базовый адрес при импорте."
  ],
  CUSTOM_UNSUPPORTED_PARAMETER: [
    "Параметр запроса не поддерживается.",
    "Проверьте параметры path и query. Для каждого {имени} в пути нужен обязательный параметр path с тем же именем. Авторизацию задайте через security."
  ],
  CUSTOM_DUPLICATE_PARAMETER: [
    "Параметр объявлен повторно.",
    "Оставьте одно объявление для каждой пары name и in в списке параметров."
  ],
  CUSTOM_UNSUPPORTED_REFERENCE: [
    "Локальная ссылка не разрешается.",
    "Проверьте адрес $ref внутри документа. Исключите циклы, соседние поля и цепочки длиннее восьми ссылок."
  ],
  CUSTOM_ENUM_EXPANSION_LIMIT: [
    "После раскрытия ссылок перечисления занимают слишком много места.",
    "Оставьте нужные операции или разделите схему. Для списков enum доступно до 16 384 байт на операцию и 256 000 байт на подключение. Не удаляйте обязательные ограничения сервиса."
  ],
  CUSTOM_UNSUPPORTED_SCHEMA: [
    "Тип данных или ограничение схемы не поддерживается.",
    "Допустимы string, integer, number и boolean. Для enum нужны от 2 до 32 разных значений одного типа. Для чисел доступны включительные границы minimum и maximum. В теле поддерживаются закрытые объекты и одномерные массивы. Не ослабляйте требования сервиса."
  ],
  CUSTOM_UNSUPPORTED_BODY: [
    "Тело запроса не поддерживается.",
    "Проверьте, что сервис принимает объект application/json. Для GET тело запроса не поддерживается."
  ],
  CUSTOM_UNSUPPORTED_SECURITY: [
    "Не удалось определить требования авторизации.",
    "Проверьте список security и объявления схем в securitySchemes или securityDefinitions. Не вставляйте ключи в документ."
  ],
  CUSTOM_AUTH_REQUIREMENT_UNSUPPORTED: [
    "Способ авторизации не поддерживается или задан неоднозначно.",
    "Сверьте требования сервиса. Поддерживаются Bearer, API-ключ в разрешённом заголовке и OAuth 2.0 Authorization Code. Не удаляйте обязательную авторизацию."
  ],
  CUSTOM_SPEC_SHAPE_INVALID: [
    "Неверная структура поля.",
    "Проверьте структуру объекта по версии OpenAPI или Swagger и повторите проверку."
  ],
  CUSTOM_UNSUPPORTED_OPERATION: [
    "Не удалось обработать операцию.",
    "Сверьте описание операции со спецификацией сервиса и повторите проверку."
  ]
} as const;

export class ConnectorFieldError extends Error {
  readonly field: string;
  constructor(code: keyof typeof fixes, field: string) {
    super(code);
    this.field = field;
  }
}

export function diagnosticIdentifier(value: string) {
  return !/(?:secret|token|password|passwd|authorization|cookie|api[-_]?key|bearer|private[-_]?key|[\w.-]{32,})/iu.test(
    value
  );
}

export function compatibilityIssue(
  operationIndex: number,
  method: string,
  path: string | null,
  field: string,
  code: string
) {
  const reason = Object.hasOwn(fixes, code)
    ? (code as keyof typeof fixes)
    : "CUSTOM_UNSUPPORTED_OPERATION";
  const [message, remediation] = fixes[reason];
  return {
    operation_index: operationIndex,
    method,
    path,
    field_path: field,
    reason,
    message,
    remediation: field.endsWith(".additionalProperties")
      ? "Для закрытого объекта перечислите допустимые поля в properties и укажите additionalProperties: false. Сверьте это ограничение с требованиями сервиса."
      : remediation,
    review_only: reason === "CUSTOM_AUTH_REQUIREMENT_UNSUPPORTED"
  };
}
