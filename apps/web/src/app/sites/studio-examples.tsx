"use client";

const ideas = [
  [
    "Портфолио",
    "Собери портфолио архитектора с крупной сеткой работ, фильтром по годам и отдельной страницей каждого проекта."
  ],
  [
    "Сайт продукта",
    "Сделай страницу запуска аудиоплеера с интерактивным выбором цвета, характеристиками и формой заявки."
  ],
  [
    "Журнал",
    "Создай журнал о путешествиях с картой маршрутов, подборками по сезонам и избранными статьями."
  ],
  [
    "Горный перевал",
    "Собери 3D-уровень с горным перевалом, разветвлёнными тропами, коллизиями скал и видом от первого лица."
  ],
  [
    "Лунная станция",
    "Сделай трёхмерную лунную базу с жилыми отсеками. Игрок ищет маршрут к командному модулю."
  ],
  [
    "Обсерватория",
    "Спроектируй 3D-головоломку в обсерватории с тайными переходами, рампами и центральной башней."
  ]
] as const;

export function StudioExamples({
  game,
  choose
}: {
  game: boolean;
  choose: (prompt: string) => void;
}) {
  const start = game ? 3 : 0;
  return (
    <section className="build-gallery" aria-label="Идеи для старта">
      {ideas.slice(start, start + 3).map(([label, prompt]) => (
        <button type="button" key={label} title={prompt} onClick={() => choose(prompt)}>
          <span>
            {label}{" "}
            <svg
              aria-hidden="true"
              width="16"
              height="16"
              viewBox="0 0 16 16"
              stroke="currentColor"
              fill="none"
              strokeLinecap="round"
              strokeWidth="1.4"
            >
              <path d="M4 12l8-8M4 4h8v8" />
            </svg>
          </span>
        </button>
      ))}
    </section>
  );
}
