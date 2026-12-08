import { confirmDialog } from './dialog';
import { useEffect, useRef, useState } from 'react';
import type { FormEvent } from 'react';
import { asRow, ClientError, describe, list, str } from './client';
import { Icon, FileTypeIcon } from './icons';
import type { Client, Row } from './client';

type Kind = 'task' | 'exam';
type Target = { id: number; name: string; gradeName: string; groups: Row[]; students: Row[] };
type Resource = { resource_id: number; resource_type: number; name: string; ask_list: Row[] };
type Question = { id: number; name: string; ask_list: Row[] };
type Group = { name: string; question_list: Question[] };
type Options = { catalog: Row; targets: Target[]; books: Row[]; chapters: Row[] };
type SavedExpectation = { name: string; classId: number; classIds: number[]; kind: Kind; objectId: number; catalogId: number; catalogIds: number[] };

const int = (value: unknown) => Number(value) || 0;
const text = (value: unknown) => str(value);
const startDefault = () => {
  const now = new Date(), pad = (value: number) => String(value).padStart(2, '0');
  return now.getFullYear() + '-' + pad(now.getMonth() + 1) + '-' + pad(now.getDate()) + 'T08:00';
};
const dateTime = (value: unknown, fallback: string) => {
  const raw = text(value).replaceAll('/', '-').replace(' ', 'T').slice(0, 16);
  return raw.length === 16 ? raw : fallback;
};
const catalogIdOf = (value: Row) => int(value.catalog_id ?? value.c_id ?? value.id);
const chapters = (rows: Row[], depth = 0): (Row & { label: string })[] => rows.flatMap(row => {
  const id = int(row.id);
  return [
    ...(id ? [{ ...row, id, label: '—'.repeat(depth) + ' ' + text(row.name) }] : []),
    ...chapters(list(row.children), depth + 1),
  ];
});
const taskRecipients = (detail: Row) => {
  const classes = Object.keys(asRow(detail.class_dict)).map(Number).filter(Boolean);
  if (!classes.length && int(detail.class_id)) classes.push(int(detail.class_id));
  return {
    classes,
    groups: list(detail.group_list).map(row => int(row.cls_id) + ':' + int(row.id)).filter(value => !value.endsWith(':0')),
    students: list(detail.stu_list).map(row => int(row.cls_id) + ':' + int(row.id)).filter(value => !value.endsWith(':0')),
    mode: [1, 2, 3].includes(int(detail.receive_type)) ? int(detail.receive_type) : 1,
  };
};
const resourceList = (detail: Row): Resource[] => list(detail.resource_list).map(row => ({
  resource_id: int(row.resource_id),
  resource_type: int(row.resource_type) || 1,
  name: text(row.name || row.display_name || row.content),
  ask_list: list(row.ask_list).map(ask => ({
    ask_id: int(ask.ask_id ?? ask.id),
    score: ask.score ?? '',
    fill_score: list(ask.fill_score),
    score_status: Boolean(ask.score_status),
  })).filter(ask => ask.ask_id),
})).filter(row => row.resource_id);
const groupList = (detail: Row): Group[] => list(detail.group_list).map(group => ({
  name: text(group.group_name || group.name || '题目'),
  question_list: list(group.q_list || group.question_list).map((question): Question => ({
    id: int(question.id ?? question.q_id),
    name: text(question.content || question.display_name),
    ask_list: list(question.ask_list).map(ask => ({
      ask_id: int(ask.ask_id ?? ask.id),
      score: ask.score ?? '',
      fill_score: list(ask.fill_score),
      score_status: Boolean(ask.score_status),
    })).filter(ask => ask.ask_id),
  })).filter(question => question.id),
})).filter(group => group.question_list.length);
const examCatalogIds = (detail: Row) => list(detail.select_catalog_list).map(catalogIdOf).filter(Boolean);
const examCatalogNames = (detail: Row) => list(detail.select_catalog_list).map(row => text(row.name)).filter(Boolean);
const sameCatalogName = (left: unknown, right: unknown) => text(left).trim() === text(right).trim();
const scoreTotal = (kind: Kind, resources: Resource[], groups: Group[]) => kind === 'task'
  ? resources.reduce((sum, resource) => sum + resource.ask_list.reduce((value, ask) => value + int(ask.score), 0), 0)
  : groups.reduce((sum, group) => sum + group.question_list.reduce((value, question) =>
      value + list(question.ask_list).reduce((score, ask) => score + int(ask.score), 0), 0), 0);

export function TaskEditor({ client, kind, row, onClose, onSaved, onExpired }: {
  client: Client; kind: Kind; row: Row | null; onClose: () => void; onSaved: (expected: SavedExpectation, returnedId: number) => Promise<void>; onExpired: () => void;
}) {
  const [options, setOptions] = useState<Options | null>(null);
  const [chapterRows, setChapters] = useState<(Row & { label: string })[]>([]);
  const chapterRequest = useRef(0);
  const [chapterBookId, setChapterBookId] = useState(0);
  const [bookId, setBookId] = useState(0), [catalogId, setCatalogId] = useState(0), [catalogIds, setCatalogIds] = useState<number[]>([]);
  const [detailCatalogId, setDetailCatalogId] = useState(0), [detailCatalogIds, setDetailCatalogIds] = useState<number[]>([]);
  const [name, setName] = useState(''), [start, setStart] = useState(startDefault), [end, setEnd] = useState(startDefault().replace('T08:00', 'T23:00'));
  const [examDate, setExamDate] = useState(startDefault().slice(0, 10)), [clock, setClock] = useState('08:00'), [duration, setDuration] = useState(60);
  const [shareType, setShareType] = useState(2), [answerOpenType, setAnswerOpenType] = useState(1), [answerMinutes, setAnswerMinutes] = useState('');
  const [scoreShowType, setScoreShowType] = useState(1), [standardSet, setStandardSet] = useState(false);
  const [standardValue, setStandardValue] = useState(''), [standardReward, setStandardReward] = useState(''), [correctType, setCorrectType] = useState(1);
  const [demand, setDemand] = useState(''), [scoreSet, setScoreSet] = useState(false), [receiveType, setReceiveType] = useState(1);
  const [classes, setClasses] = useState<number[]>([]), [groups, setGroups] = useState<string[]>([]), [students, setStudents] = useState<string[]>([]);
  const [resources, setResources] = useState<Resource[]>([]), [examGroups, setExamGroups] = useState<Group[]>([]);
  const [pickerType, setPickerType] = useState(1), [keyword, setKeyword] = useState(''), [pickerRows, setPickerRows] = useState<Row[]>([]), [picker, setPicker] = useState(false);
  const [busy, setBusy] = useState(false), [error, setError] = useState(''), [notice, setNotice] = useState(''), [committed, setCommitted] = useState(false);
  const [pickerPage, setPickerPage] = useState({ page:1, totalPage:1 });
  const [ready, setReady] = useState(!row);
  const editing = Boolean(row) && !row?._new;
  const objectId = int(row?.object_id ?? row?.tea_task_id ?? row?.tea_exam_id ?? row?.task_id ?? row?.exam_id ?? row?.id);
  const detailId = kind === 'task' ? objectId : int(row?.id ?? row?.tea_exam_id ?? row?.exam_id);
  const targets = (options?.targets || []).filter(target => classes.includes(target.id));
  const itemCount = kind === 'task' ? resources.length : examGroups.reduce((sum, group) => sum + group.question_list.length, 0);
  const total = scoreTotal(kind, resources, examGroups);
  const fail = (value: unknown) => {
    setError(describe(value));
    if (value instanceof ClientError && value.status === 401) onExpired();
    if (value instanceof ClientError && value.uncertain) {
      setCommitted(true);
      setNotice('写入结果未知，请到学校原系统核对实际状态。本表单已暂停提交。');
    }
  };
  const fetchChapters = async (book: number) => {
    if (!book) return [];
    const requestId = ++chapterRequest.current;
    const rows = chapters(list(await client.request<Row[]>('workbench/catalog-chapters', { bookId: book })));
    if (!rows.length) throw new Error('当前教材没有可关联章节');
    if (requestId !== chapterRequest.current) return null;
    const ids = new Set(rows.map(row => int(row.id)));
    setCatalogId(current => ids.has(current) ? current : 0);
    setCatalogIds(current => current.filter(value => ids.has(value)));
    return rows;
  };
  const loadChapters = async (book: number) => {
    if (!book) return;
    ++chapterRequest.current;
    setChapterBookId(0);
    try {
      const rows = await fetchChapters(book);
      if (rows && book !== bookId) {
        setBookId(book); setChapters(rows); setChapterBookId(book); setCatalogId(0); setCatalogIds([]);
      }
    } catch (value) { fail(value); }
  };
  const askLists = async (ids: number[]) => {
    if (!ids.length) return new Map<number, Row[]>();
    const result = await client.request<Row[]>('workbench/task-editor-question-asks', { ids });
    return new Map(list(result).map(item => [int(item.id), list(item.ask_list).map(ask => ({
      ask_id: int(ask.ask_id ?? ask.id), score: '', fill_score: [], score_status: false,
    })).filter(ask => ask.ask_id)]));
  };

  useEffect(() => {
    let live = true;
    setReady(!row);
    void (async () => {
      try {
        const loaded = asRow(await client.request<Row>('workbench/task-editor-options'));
        const next: Options = {
          catalog: asRow(loaded.catalog), books: list(loaded.books), chapters: list(loaded.chapters),
          targets: list(loaded.targets).map(target => ({ id: int(target.id), name: text(target.name), gradeName: text(target.gradeName), groups: list(target.groups), students: list(target.students) })).filter(target => target.id),
        };
        if (!live) return;
        const initialBook = int(next.catalog.book_id ?? next.books[0]?.book_id ?? next.books[0]?.id);
        setOptions(next); setChapters(chapters(next.chapters)); setChapterBookId(initialBook);
        setBookId(initialBook); setCatalogId(int(next.catalog.catalog_id)); setCatalogIds([int(next.catalog.catalog_id)].filter(Boolean));
        if (!row) return;
        const detail = asRow(await client.request<Row>(kind === 'task' ? 'workbench/task-detail' : 'workbench/exam-detail', {
          id: detailId, classId: int(row.class_id ?? row.cls_id),
        }));
        if (!live) return;
        setName(text(detail.name || row.name)); setShareType(int(detail.share_type ?? row.share_type) || 2);
        setAnswerOpenType(int(detail.answer_open_type) || 1); setAnswerMinutes(text(detail.answer_open_time));
        setScoreShowType(int(detail.score_show_type) === 2 ? 2 : 1); setStandardSet(int(detail.standard_set) === 1);
        setStandardValue(text(detail.standard_value)); setStandardReward(text(detail.standard_reward));
        setCorrectType(int(detail.correction_type ?? detail.correct_type ?? row.correct_type) || 1);
        if (kind === 'task') {
          const recipients = taskRecipients(detail);
          setClasses(recipients.classes); setGroups(recipients.groups); setStudents(recipients.students); setReceiveType(recipients.mode);
          const nextBook = int(detail.book_id || row.book_id || next.catalog.book_id || next.catalog.id || next.books[0]?.book_id || next.books[0]?.id);
          const nextChapters = nextBook ? await fetchChapters(nextBook) : chapters(next.chapters);
          if (!live) return;
          if (!nextChapters) return;
          setBookId(nextBook); setChapters(nextChapters); setChapterBookId(nextBook);
          const selectedCatalog = int(detail.catalog_id || row.catalog_id || next.catalog.catalog_id);
          setDetailCatalogId(int(detail.catalog_id) || selectedCatalog);
          setCatalogId(nextChapters.some(chapter => int(chapter.id) === selectedCatalog) ? selectedCatalog : 0);
          setStart(dateTime(detail.start_time || row.start_time, startDefault())); setEnd(dateTime(detail.end_time || row.end_time, startDefault().replace('T08:00', 'T23:00')));
          setScoreSet(int(detail.score_set) === 1); setDemand(text(detail.demand));
          const values = resourceList(detail);
          const missing = values.filter(value => value.resource_type === 1 && !value.ask_list.length).map(value => value.resource_id);
          const found = await askLists(missing);
          if (live) setResources(values.map(value => value.ask_list.length ? value : { ...value, ask_list: found.get(value.resource_id) || [] }));
        } else {
          setClasses(list(detail.receive_class).map(value => int(value.id ?? value.class_id)).filter(Boolean));
          const requestedBook = int(detail.book_id || row.book_id || next.catalog.book_id || next.catalog.id);
          const nextBook = requestedBook || int(next.books[0]?.book_id || next.books[0]?.id);
          const nextChapters = nextBook ? await fetchChapters(nextBook) : chapters(next.chapters);
          if (!live) return;
          if (!nextChapters) return;
          setBookId(nextBook); setChapters(nextChapters); setChapterBookId(nextBook);
          setExamDate(text(detail.exam_date || row.exam_time).slice(0, 10) || startDefault().slice(0, 10));
          setClock(text(detail.begin_time || String(row.exam_time || '').split('~')[0]).trim().slice(-5) || '08:00');
          setDuration(int(detail.duration) || 60);
          const values = groupList(detail);
          const missing = values.flatMap(group => group.question_list).filter(question => !list(question.ask_list).length).map(question => int(question.id));
          const found = await askLists(missing);
          if (live) {
            setExamGroups(values.map(group => ({ ...group, question_list: group.question_list.map(question =>
              list(question.ask_list).length ? question : { ...question, ask_list: found.get(int(question.id)) || [] }) })));
            const selectedCatalogs = examCatalogIds(detail);
            const ids = selectedCatalogs.length
              ? selectedCatalogs
              : nextChapters.filter(chapter => examCatalogNames(detail).some(name => sameCatalogName(name, chapter.name))).map(chapter => int(chapter.id));
            const selected = ids.filter(value => nextChapters.some(chapter => int(chapter.id) === value));
            setDetailCatalogIds(selected); setCatalogIds(selected);
          }
        }
      } catch (value) { if (live) fail(value); }
      finally { if (live) setReady(true); }
    })();
    return () => { live = false; };
  }, [client, kind, row, detailId]);

  const openPicker = async (type = pickerType, pageNo = 1) => {
    setPicker(true); setPickerType(type); setError('');
    try {
      const result = asRow(await client.request<Record<string, unknown>>('workbench/resource-plaza', {
        type, catalogId: kind === 'task' ? catalogId : catalogIds[0], page: pageNo, keyword,
      }));
      setPickerRows(list(result.rows));
      const meta = asRow(result.meta);
      setPickerPage({ page: int(meta.curPage ?? meta.cur_page ?? pageNo) || pageNo, totalPage: Math.max(1, int(meta.numPages ?? meta.totalPage ?? meta.total_page ?? 1)) });
    } catch (value) { fail(value); }
  };
  const add = async (item: Row) => {
    const resourceId = int(item.resource_id ?? item.id), resourceType = int(item.resource_type) || pickerType;
    if (!resourceId || committed) return;
    if (kind === 'exam' && resourceType !== 1) return setError('考试内容只能选择习题');
    setBusy(true); setError('');
    try {
      const asks = resourceType === 1 ? (await askLists([resourceId])).get(resourceId) || [] : [];
      if (resourceType === 1 && !asks.length) throw new Error('该习题没有可配置分值的小问，未加入作业或考试');
      if (kind === 'task') setResources(current => current.some(value => value.resource_id === resourceId && value.resource_type === resourceType)
        ? current.filter(value => value.resource_id !== resourceId || value.resource_type !== resourceType)
        : [...current, { resource_id: resourceId, resource_type: resourceType, name: text(item.name || item.display_name || item.content), ask_list: asks }]);
      else {
        const groupName = text(item.q_type_name || item.name) || '题目';
        const question: Question = { id: resourceId, name: text(item.content || item.display_name), ask_list: asks };
        setExamGroups(current => {
          if (current.some(group => group.question_list.some(value => int(value.id) === resourceId))) return current.map(group => ({
            ...group, question_list: group.question_list.filter(value => int(value.id) !== resourceId),
          })).filter(group => group.question_list.length);
          if (current.some(group => group.name === groupName)) return current.map(group => group.name === groupName ? { ...group, question_list: [...group.question_list, question] } : group);
          return [...current, { name: groupName, question_list: [question] }];
        });
      }
    } catch (value) { fail(value); } finally { setBusy(false); }
  };
  const setScore = (questionId: number, askId: number, value: string) => {
    if (kind === 'task') setResources(current => current.map(resource => resource.resource_id === questionId ? {
      ...resource, ask_list: resource.ask_list.map(ask => int(ask.ask_id) === askId ? { ...ask, score: value } : ask),
    } : resource));
    else setExamGroups(current => current.map(group => ({ ...group, question_list: group.question_list.map(question => int(question.id) === questionId ? {
      ...question, ask_list: question.ask_list.map(ask => int(ask.ask_id) === askId ? { ...ask, score: value } : ask),
    } : question) })));
  };
  const remove = (questionId: number) => {
    if (kind === 'task') setResources(current => current.filter(value => value.resource_id !== questionId));
    else setExamGroups(current => current.map(group => ({ ...group, question_list: group.question_list.filter(value => int(value.id) !== questionId) })).filter(group => group.question_list.length));
  };
  const save = async (event: FormEvent) => {
    event.preventDefault();
    if (committed) return;
    if (!name.trim()) return setError('请输入名称');
    if (chapterBookId !== bookId) return setError('教材已切换，请等待章节加载完成');
    if (kind === 'task' ? !catalogId : !catalogIds.length) return setError('请选择章节');
    if (!classes.length) return setError('请选择接收班级');
    if (!itemCount) return setError(kind === 'task' ? '作业内容不能为空' : '考试题目不能为空');
    if (kind === 'task' && resources.some(resource => resource.resource_type === 1 && !resource.ask_list.length)) return setError('存在没有可配置小问的习题，请移除后重新选择');
    if (kind === 'exam' && examGroups.some(group => group.question_list.some(question => !question.ask_list.length))) return setError('存在没有可配置小问的题目，请移除后重新选择');
    if (kind === 'exam' && examGroups.some(group => group.question_list.some(question => question.ask_list.some(ask => !int(ask.score))))) return setError('请填写所有小问分值');
    if (scoreSet && kind === 'task' && resources.some(resource => resource.resource_type === 1 && resource.ask_list.some(ask => !int(ask.score)))) return setError('请填写所有小问分值');
    if (standardSet && (!Number(standardValue) || !Number(standardReward))) return setError('请填写有效的达标率和奖励分');
    if (!await confirmDialog('确认' + (editing ? '保存' : '创建') + (kind === 'task' ? '作业' : '考试') + '“' + name.trim() + '”？\n接收班级 ' + classes.length + ' 个，内容 ' + itemCount + ' 项，总分 ' + total + ' 分。')) return;
    setBusy(true); setError(''); setNotice('');
    const common = { name: name.trim(), shareType, answerOpenType, answerOpenTime: answerOpenType === 3 ? answerMinutes : 0,
      scoreShowType, standardSet: standardSet ? 1 : 0, standardValue, standardReward, correctType };
    const payload = kind === 'task' ? {
      ...common, teaRsId: editing ? int(row?.rs_id ?? row?.tea_rs_id) : 0, taskId: editing ? objectId : 0,
      catalogId, oldCatalogId: editing ? detailCatalogId || catalogId : catalogId,
      startTime: start.replace('T', ' '), endTime: end.replace('T', ' '), receiveType,
      selectClassList: targets.map(target => ({ id: target.id, name: target.name })), clsIds: classes,
      groupList: groups.map(value => { const parts = value.split(':').map(Number); return { id: parts[1], cls_id: parts[0], type: 1 }; }),
      stuList: students.map(value => { const parts = value.split(':').map(Number); return { id: parts[1], cls_id: parts[0] }; }),
      scoreSet: scoreSet ? 1 : 0, demand, resources, taskType: 1,
    } : {
      ...common, teaExamId: editing ? detailId : 0, examDate, startTime: clock, duration,
      catalogIds, receiveClass: classes, groups: examGroups,
    };
    try {
      const saved = asRow(await client.request('workbench/' + (kind === 'task' ? 'task-editor-save' : 'exam-editor-save'), payload, { confirmed: true }));
      const returnedId = int(saved.tea_task_id ?? saved.tea_exam_id ?? saved.task_id ?? saved.exam_id ?? saved.id);
      setCommitted(true); setNotice('正在保存…');
      try {
        await onSaved({ name: name.trim(), classId: classes[0] || 0, classIds: classes, kind, objectId: editing ? objectId : 0,
          catalogId: kind === 'task' ? catalogId : 0, catalogIds: kind === 'exam' ? catalogIds : detailCatalogIds }, returnedId);
        onClose();
      }
      catch (value) { setNotice('已保存，请刷新列表查看。' + describe(value)); }
    } catch (value) {
      if (value instanceof ClientError && value.status === 409) setCommitted(true);
      fail(value);
    } finally { setBusy(false); }
  };

  return <section className="panel task-editor">
    <div className="between"><h2>{editing ? '编辑' : '新建'}{kind === 'task' ? '作业' : '考试'}</h2><button onClick={onClose}><Icon name="close" size={16} />关闭</button></div>
    {error && <p role="alert" className="message error">{error}</p>}{notice && <p role="status" className="message">{notice}</p>}
    {!options && !error && <p role="status" className="empty">正在读取章节、接收班级和当前课堂范围…</p>}
    {options && !ready && <p role="status" className="empty">正在恢复作业或考试内容…</p>}
    {options && ready && <form className="stack" onSubmit={event => void save(event)}>
      <div className="editor-grid">
        <label>名称<input value={name} maxLength={40} onChange={event => setName(event.target.value)} required /></label>
        <label>教材<select value={bookId} onChange={event => { void loadChapters(Number(event.target.value)); }}>{options.books.map(book => <option key={int(book.id ?? book.book_id)} value={int(book.id ?? book.book_id)}>{text(book.name)}</option>)}</select></label>
        <label>{kind === 'task' ? '作业章节' : '关联章节'}<select value={kind === 'task' ? catalogId : catalogIds[0] || ''} onChange={event => {
          const id = Number(event.target.value);
          if (!id) return;
          if (kind === 'task') setCatalogId(id);
          setCatalogIds(current => current.includes(id) ? current.filter(value => value !== id) : [...current, id]);
        }}><option value="">请选择章节</option>{chapterRows.map(chapter => <option key={int(chapter.id)} value={int(chapter.id)}>{chapter.label}</option>)}</select></label>
        {kind === 'task' ? <><label>发布时间<input type="datetime-local" value={start} onChange={event => setStart(event.target.value)} required /></label><label>截止时间<input type="datetime-local" value={end} onChange={event => setEnd(event.target.value)} required /></label></> : <><label>考试日期<input type="date" value={examDate} onChange={event => setExamDate(event.target.value)} required /></label><label>开始时间<input type="time" value={clock} onChange={event => setClock(event.target.value)} required /></label><label>时长（分钟）<input type="number" min="1" max="720" value={duration} onChange={event => setDuration(Math.min(720, Number(event.target.value)))} required /></label></>}
        <label>共享范围<select value={shareType} onChange={event => setShareType(Number(event.target.value))}><option value="2">本校共享</option><option value="1">仅自己可见</option></select></label>
        <label>答案开放<select value={answerOpenType} onChange={event => setAnswerOpenType(Number(event.target.value))}><option value="1">完成时</option><option value="2">截止时</option><option value="3">自定义分钟</option>{kind === 'exam' && <option value="4">手动推送</option>}</select></label>
        {answerOpenType === 3 && <label>开放分钟<input type="number" min="1" value={answerMinutes} onChange={event => setAnswerMinutes(event.target.value)} required /></label>}
        <label>成绩显示<select value={scoreShowType} onChange={event => setScoreShowType(Number(event.target.value))}><option value="1">立即显示</option><option value="2">答案开放后显示</option></select></label>
        <label>批改方式<select value={correctType} onChange={event => setCorrectType(Number(event.target.value))}><option value="1">老师批改</option><option value="2">组长批改</option><option value="3">学生互批</option></select></label>
      </div>
      <fieldset><legend>达标率</legend><label className="check"><input type="checkbox" checked={standardSet} onChange={event => setStandardSet(event.target.checked)} />设置正确率与奖励分</label>{standardSet && <div className="actions"><label>正确率<input type="number" min="1" max="100" value={standardValue} onChange={event => setStandardValue(event.target.value)} /></label><label>奖励分<input type="number" min="1" max="100" value={standardReward} onChange={event => setStandardReward(event.target.value)} /></label></div>}</fieldset>
      <fieldset><legend>接收班级</legend><div className="target-grid">{options.targets.map(target => <label className="check" key={target.id}><input type="checkbox" checked={classes.includes(target.id)} onChange={event => {
        setClasses(current => event.target.checked ? [...current, target.id] : current.filter(value => value !== target.id));
        if (!event.target.checked) { setGroups(current => current.filter(value => !value.startsWith(target.id + ':'))); setStudents(current => current.filter(value => !value.startsWith(target.id + ':'))); }
      }} />{text(target.gradeName)}{target.name}</label>)}</div>
      {kind === 'task' && <div className="stack"><label>作业接收方式<select value={receiveType} onChange={event => setReceiveType(Number(event.target.value))}><option value="1">按班级</option><option value="2">按小组</option><option value="3">按学生</option></select></label>
        {receiveType === 2 && targets.flatMap(target => target.groups.map(group => ({ group, classId:target.id, className:target.name }))).map(({ group, classId, className }) => <label className="check" key={classId + ':' + int(group.id)}><input type="checkbox" checked={groups.includes(classId + ':' + int(group.id))} onChange={event => setGroups(current => event.target.checked ? [...current, classId + ':' + int(group.id)] : current.filter(value => value !== classId + ':' + int(group.id)))} />{className} · {text(group.name)}</label>)}
        {receiveType === 3 && targets.flatMap(target => target.students.map(student => ({ student, classId:target.id, className:target.name }))).map(({ student, classId, className }) => <label className="check" key={classId + ':' + int(student.id)}><input type="checkbox" checked={students.includes(classId + ':' + int(student.id))} onChange={event => setStudents(current => event.target.checked ? [...current, classId + ':' + int(student.id)] : current.filter(value => value !== classId + ':' + int(student.id)))} />{className} · {text(student.name)}</label>)}
      </div>}
      </fieldset>
      {kind === 'task' && <fieldset><legend>内容与分值</legend><label className="check"><input type="checkbox" checked={scoreSet} onChange={event => setScoreSet(event.target.checked)} />启用自定义分值</label><div className="actions"><button type="button" onClick={() => void openPicker(2)}>从资源库添加</button><span className="pill">内容 {resources.length} · 总分 {total}</span></div>
        {resources.map(resource => <article className="editor-item" key={resource.resource_type + ':' + resource.resource_id}><div className="between"><strong className="file-cell"><FileTypeIcon compact name={resource.name} /><span>{resource.name || ('资源 ' + resource.resource_id)}</span></strong><button type="button" className="danger" onClick={() => remove(resource.resource_id)}>移除</button></div>{scoreSet && resource.ask_list.map(ask => <label className="score-row" key={int(ask.ask_id)}>小问 {int(ask.ask_id)}<input type="number" min="0" value={text(ask.score)} onChange={event => setScore(resource.resource_id, int(ask.ask_id), event.target.value)} /></label>)}</article>)}
      <label>作业要求<textarea value={demand} maxLength={100} onChange={event => setDemand(event.target.value)} /></label></fieldset>}
      {kind === 'exam' && <fieldset><legend>关联章节与题目</legend><div className="actions">{catalogIds.map(id => { const chapter = chapterRows.find(value => int(value.id) === id); return <button type="button" key={id} className="selected" aria-label={'移除 ' + (chapter?.label || id)} onClick={() => setCatalogIds(current => current.filter(value => value !== id))}>{chapter?.label || id}<Icon name="close" size={16} /></button>; })}<button type="button" onClick={() => void openPicker(1)}>从资源库添加题目</button><span className="pill">题目 {itemCount} · 总分 {total}</span></div>
        {examGroups.map(group => <section className="subpanel" key={group.name}><h3>{group.name}</h3>{group.question_list.map(question => <article className="editor-item" key={question.id}><div className="between"><strong>{question.name || ('题目 ' + question.id)}</strong><button type="button" className="danger" onClick={() => remove(question.id)}>移除</button></div>{list(question.ask_list).map(ask => <label className="score-row" key={int(ask.ask_id)}>小问 {int(ask.ask_id)}<input type="number" min="0" value={text(ask.score)} onChange={event => setScore(question.id, int(ask.ask_id), event.target.value)} /></label>)}</article>)}</section>)}
      </fieldset>}
      <div className="save-bar"><span>接收 {classes.length} 个班级 · {itemCount} 项内容 · 总分 {total}</span><button className="primary" disabled={busy || committed}><Icon name="save" size={16} />{busy ? '正在保存…' : editing ? '保存' : '创建'}</button></div>
    </form>}
    {picker && <section className="subpanel" role="dialog" aria-label="资源库"><div className="between"><h3>资源库</h3><button onClick={() => setPicker(false)}><Icon name="close" size={16} />关闭</button></div><div className="actions"><button className={pickerType === 1 ? 'selected' : ''} onClick={() => void openPicker(1)}>习题</button>{kind === 'task' && <button className={pickerType === 2 ? 'selected' : ''} onClick={() => void openPicker(2)}>素材</button>}<label>关键词<input value={keyword} onChange={event => setKeyword(event.target.value)} /></label><button onClick={() => void openPicker(pickerType, 1)}><Icon name="search" size={16} />查询</button></div>
      <ul className="tile-list">{pickerRows.map((item, index) => <li className="item" key={int(item.resource_id ?? item.id) || index}><span className={pickerType === 2 ? 'file-cell' : undefined}>{pickerType === 2 && <FileTypeIcon compact name={text(item.name || item.content || item.display_name)} />}<span>{text(item.name || item.content || item.display_name)}</span></span><button disabled={busy} onClick={() => void add(item)}>加入或移除</button></li>)}</ul>
      <div className="actions"><button disabled={busy || pickerPage.page <= 1} onClick={() => void openPicker(pickerType, pickerPage.page - 1)}>上一页</button><span>第 {pickerPage.page} / {pickerPage.totalPage} 页</span><button disabled={busy || pickerPage.page >= pickerPage.totalPage} onClick={() => void openPicker(pickerType, pickerPage.page + 1)}>下一页</button></div></section>}
  </section>;
}
