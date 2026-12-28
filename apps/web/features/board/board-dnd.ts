import {
  type CollisionDetection,
  KeyboardCode,
  KeyboardSensor,
  MouseSensor,
  TouchSensor,
  useSensor,
  useSensors,
} from '@dnd-kit/core';
import { useLayoutEffect, useRef } from 'react';

/** Place in a column, counting its visible cards without the one being moved. */
export interface Slot {
  columnId: string;
  index: number;
}

/**
 * With a pointer: the column under it, or the nearest one, and how many cards have their middle
 * above it. Reads the page directly because the lists scroll during the drag.
 */
export const detectSlot: CollisionDetection = ({
  active,
  droppableContainers,
  pointerCoordinates,
}) => {
  if (!pointerCoordinates) return [];
  const { x, y } = pointerCoordinates;
  let nearest: { node: HTMLElement; id: string; distance: number } | null = null;
  for (const { id, node } of droppableContainers) {
    if (!node.current) continue;
    const { left, right } = node.current.getBoundingClientRect();
    const distance = Math.max(left - x, x - right, 0);
    if (!nearest || distance < nearest.distance) {
      nearest = { node: node.current, id: String(id), distance };
    }
  }
  if (!nearest) return [];
  const index = [...nearest.node.querySelectorAll<HTMLElement>('[data-card]')].filter((card) => {
    if (card.dataset.card === active.id) return false;
    const { top, height } = card.getBoundingClientRect();
    return top + height / 2 < y;
  }).length;
  return [{ id: nearest.id, data: { slot: { columnId: nearest.id, index } satisfies Slot } }];
};

export type Arrow = 'up' | 'down' | 'left' | 'right';

const ARROWS: Record<string, Arrow> = {
  [KeyboardCode.Up]: 'up',
  [KeyboardCode.Down]: 'down',
  [KeyboardCode.Left]: 'left',
  [KeyboardCode.Right]: 'right',
};

/** The keyboard jumps from place to place instead of moving pixels, so it returns no coordinates. */
export function useBoardSensors(onArrow: (arrow: Arrow) => void) {
  // A sensor keeps the options it started with, and what an arrow does depends on the previous one.
  const latest = useRef(onArrow);
  useLayoutEffect(() => {
    latest.current = onArrow;
  });
  return useSensors(
    useSensor(MouseSensor, { activationConstraint: { distance: 5 } }),
    // A long press, so that a finger can still scroll the board.
    useSensor(TouchSensor, { activationConstraint: { delay: 250, tolerance: 8 } }),
    useSensor(KeyboardSensor, {
      keyboardCodes: {
        start: [KeyboardCode.Space, KeyboardCode.Enter],
        end: [KeyboardCode.Space, KeyboardCode.Enter],
        cancel: [KeyboardCode.Esc, KeyboardCode.Tab],
      },
      coordinateGetter: (event) => {
        const arrow = ARROWS[event.code];
        if (!arrow) return undefined;
        event.preventDefault();
        latest.current(arrow);
        return undefined;
      },
    }),
  );
}
