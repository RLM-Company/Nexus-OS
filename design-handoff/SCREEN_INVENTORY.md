# Карта экранов

Пути от apps/web/src/app. Для поверхностей с query базовая страница — page.tsx.

| Экран             | Вход и реализация                                                                 | Точка интеграции и контроль                                          |
| ----------------- | --------------------------------------------------------------------------------- | -------------------------------------------------------------------- |
| Kosmora           | /?mode=kosmora, chat-response.tsx                                                 | сообщения, очередь, поток, вложения, восстановление                  |
| Work              | /?mode=work, work-delivery                                                        | этапы, критик, подтверждение, скачать результат                      |
| Koscode           | /?mode=coscode, /code-agent                                                       | сессии, файлы, diff, терминал, подтверждение PR                      |
| Stars             | /?surface=multi-agent, /stars/organizations, stars/organizations/team-console.tsx | карта, масштаб, связи, спутники, роли, чаты, несохранённое состояние |
| Agent Studio      | /agent-studio                                                                     | состав и предложения, сохранить границу активации                    |
| Studio            | workspace-sections.tsx, studio-ribbon.tsx                                         | раскрываемый список, переход непосредственно в инструмент            |
| Sites             | /?surface=sites, sites/sites-workbench.tsx                                        | чат, проект, дерево, preview, история, экспорт                       |
| Games             | /?surface=games, games/games-workbench.tsx                                        | агент, сцена, runtime, диагностика, экспорт                          |
| Documents         | /?surface=files, documents-v2-template-panel.tsx                                  | импорт, шаблоны, редактор, история и проверка DOCX                   |
| Tables            | studio-data-workbench.tsx в файлах                                                | сетка, формулы, выделение, диаграммы и XLSX                          |
| Research          | /?surface=research, /research-workspace                                           | источники, цитаты, отчёт, экспорт                                    |
| Images            | /?surface=images, workspace-sections.tsx                                          | варианты, референсы, история задач                                   |
| Presentations     | /?surface=presentations, /presentations                                           | генерация, редактор, заметки и PPTX                                  |
| Интеграции        | /?surface=apps, /custom-integrations/[projectId]                                  | авторизация, области доступа, отключение                             |
| Настройки         | /personal-settings, personal-settings/settings-center.tsx                         | профиль, общение, оформление и доступность                           |
| Администрирование | /control-center, /finance-admin, /security-admin                                  | разграничение прав, журнал, финансовые ограничения, остановка        |
