import { useEffect, useRef } from 'react';
import { isAndroid } from '../../lib/tauri';

interface AndroidSplashScreenProps {
  onAnimationEnd: () => void;
  isReady: boolean;
}

export const AndroidSplashScreen = ({ onAnimationEnd, isReady }: AndroidSplashScreenProps) => {
  const onAnimationEndRef = useRef(onAnimationEnd);

  useEffect(() => {
    onAnimationEndRef.current = onAnimationEnd;
  }, [onAnimationEnd]);

  useEffect(() => {
    if (isAndroid && !isReady) return;
    const splash = document.getElementById('native-splash');
    const finish = () => {
      splash?.remove();
      onAnimationEndRef.current();
    };
    if (!splash || !isAndroid || window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
      finish();
      return;
    }

    // Entrance runs during boot. Only let the remaining entrance settle on fast starts.
    const entrance = splash.querySelector('img')?.getAnimations()[0];
    const remaining = entrance ? Math.max(0, 520 - Number(entrance.currentTime)) : 0;
    let removal: number | undefined;
    const exit = window.setTimeout(() => {
      splash.style.opacity = '0';
      splash.style.transform = 'scale(1.05)';
      removal = window.setTimeout(finish, 260);
    }, remaining);
    return () => {
      window.clearTimeout(exit);
      window.clearTimeout(removal);
    };
  }, [isReady]);

  return null;
};
