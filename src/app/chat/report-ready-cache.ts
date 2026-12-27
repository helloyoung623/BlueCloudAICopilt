// 每轮的临时文件缓存，只服务于 run.end 之前已经完成的保存。
export function createReportReadyCache<T>() {
  let ready: T[] = [];
  let open = true;
  return {
    remember(file: T) {
      if (open) ready.push(file);
    },
    take() {
      const files = ready;
      open = false;
      ready = [];
      return files;
    },
    close() {
      open = false;
      ready = [];
    },
  };
}
