import { useState, useRef, useEffect, useCallback } from "react";

export interface AppendOnlyStreamOptions<T> {
  /** Функция получения уникального ключа элемента (например, it => it.id или it => it.value) */
  getKey: (item: T) => string | number;
  /** Активен ли режим потокового/пакетного притока данных (когда перетасовка нежелательна) */
  isStreaming?: boolean;
  /** Ключ контекста запроса/фильтрации. При изменении список мгновенно переинициализируется */
  resetKey?: unknown;
}

/**
 * Хук стабильной фиксации видимого среза данных:
 * 
 * Механика:
 * 1. В режиме потокового приёма (isStreaming = true) все уже отображённые на экране
 *    элементы намертво сохраняют свои координаты и порядок (0 layout shift).
 * 2. Данные уже отображаемых элементов (например, счётчик треков count) обновляются
 *    на месте без изменения их порядковых позиций.
 * 3. Любые новые элементы, приходящие из бэкенда/сокета/порций, досыпаются строго
 *    в конец массива, плавно заполняя свободное пространство внизу/справа.
 * 4. При выходе из режима стриминга (isStreaming = false) или по вызову flushToSort()
 *    список перестраивается в свой актуальный полный порядок (например, А–Я).
 */
export function useAppendOnlyStream<T>(
  incomingData: T[],
  options: AppendOnlyStreamOptions<T>,
) {
  const { getKey, isStreaming = false, resetKey } = options;
  const getKeyRef = useRef(getKey);
  getKeyRef.current = getKey;

  const [displayedData, setDisplayedData] = useState<T[]>(incomingData);
  const prevResetKeyRef = useRef(resetKey);

  useEffect(() => {
    const resetKeyChanged = prevResetKeyRef.current !== resetKey;
    prevResetKeyRef.current = resetKey;

    if (!isStreaming || resetKeyChanged) {
      // Обычный режим или сменился контекст фильтра/запроса:
      // синхронизируем данные синхронно в полном порядке
      setDisplayedData((prev) => {
        if (prev === incomingData) return prev;
        if (prev.length === incomingData.length && prev.every((it, i) => it === incomingData[i])) {
          return prev;
        }
        return incomingData;
      });
      return;
    }

    // Режим потокового притока: сохраняем позиции уже показанных элементов,
    // обновляем их внутренние поля (например, count) и досыпаем новые строго в хвост.
    // Элементы, которых больше нет в incomingData (отфильтрованы), удаляются.
    const getKeyFn = getKeyRef.current;
    setDisplayedData((prev) => {
      if (prev.length === 0) {
        return incomingData;
      }

      const incomingMap = new Map<string | number, T>();
      for (const item of incomingData) {
        incomingMap.set(getKeyFn(item), item);
      }

      let hasChanges = false;
      const existingKeys = new Set<string | number>();
      const updatedPrev: T[] = [];
      for (const item of prev) {
        const key = getKeyFn(item);
        const updated = incomingMap.get(key);
        if (updated !== undefined) {
          existingKeys.add(key);
          const isShallowEqual =
            typeof item === "object" && item !== null && typeof updated === "object" && updated !== null
              ? Object.keys(item as Record<string, unknown>).every(
                  (k) => (item as Record<string, unknown>)[k] === (updated as Record<string, unknown>)[k]
                )
              : item === updated;

          if (!isShallowEqual) {
            hasChanges = true;
            updatedPrev.push(updated);
          } else {
            updatedPrev.push(item);
          }
        } else {
          // Элемент отсутствует в актуальных данных (отфильтрован или удалён)
          hasChanges = true;
        }
      }

      const trulyNew: T[] = [];
      for (const item of incomingData) {
        const key = getKeyFn(item);
        if (!existingKeys.has(key)) {
          existingKeys.add(key);
          trulyNew.push(item);
        }
      }

      if (trulyNew.length === 0 && !hasChanges) {
        return prev;
      }
      return trulyNew.length === 0 ? updatedPrev : [...updatedPrev, ...trulyNew];
    });
  }, [incomingData, isStreaming, resetKey]);

  const flushToSort = useCallback(() => {
    setDisplayedData(incomingData);
  }, [incomingData]);

  return { displayedData, flushToSort };
}
