// Sentences that the claim check used to remove although they are true, each with a false one that must still go.
import { describe, expect, it } from 'vitest';
import { type ClaimContext, createClaimGuard } from '../src/core/claimGuard';
const cp = (value: number, moves: string) => ({ fen: '', pvs: [{ score: { type: 'cp' as const, value }, moves: moves.split(' ') }] });
const ctx = (fen: string, moveUci: string, b: any, a: any, verdict: any = null): ClaimContext => ({ fen, moveUci, evalBefore: b, evalAfter: a, facts: [], verdict } as any);
const drops = (c: ClaimContext, text: string) => createClaimGuard(c)!.check(text, true).dropped;
const THREAT = ctx('2kr3r/1pp3Rp/p2b4/8/6P1/2p4P/PP4P1/R1B3K1 b - - 0 21', 'c3b2', cp(-619, 'd6e5 g7e7 c3b2 c1b2 e5b2 a1f1 b2d4 g1h2'), cp(-23, 'c1b2 d8f8 a1e1 b7b5'), 'Mistake');
const REPLY = ctx('r7/5pk1/n2Qbnp1/q6p/p2NP2P/P2N1PP1/1p6/1KrR1B1R w - - 5 26', 'd1c1', cp(393, 'd3c1 b2c1q d1c1 a8b8 b1a1 f6e8 d4e6 f7e6'), cp(-220, 'b2c1q d3c1 a8b8 b1c2 b8c8 c2d1'), 'Blunder');
const BF4 = ctx('4rrk1/pb1n2pp/8/3pP3/2pq2Q1/5B2/PP4PP/R1B2R1K b - - 0 24', 'd4d3', cp(-903, 'd4g4 c1e3 g4g6 e3a7 d7e5 f3e2 f8f1 e2f1'), cp(-19, 'c1f4 d7c5 f4g3'), 'Blunder');
const BXF7 = ctx('r1bqk2r/pppp1p2/2nb1npp/5Q2/2B1p1PP/4P3/PPPP1P2/RNB1K1NR w KQkq - 0 8', 'c4f7', cp(-374, 'f5b5 c6e5 c4b3 c7c6 b5f1 d6c7'), cp(-820, 'e8f7 f5b5 f6g4'), 'Mistake');
const RXF7 = ctx('r5k1/pp1b1r2/2n4p/2Bn3N/8/PB6/1P4PP/4RRK1 w - - 5 31', 'f1f7', cp(700, 'b3d5 d7f5 d5f7 g8f7 f1f5 f7g6'), cp(650, 'g8f7 b3d5 f7g6 h5f4 g6g5 e1f1 a8e8 g2g3'), 'Good');
const DXE5 = ctx('r2q1rk1/pp3p1p/3pbbp1/2p1P3/2P5/N1P1BN2/PP4PP/R2Q1RK1 b - - 0 13', 'd6e5', cp(-598, 'd6e5 e3c5 d8a5 c5f8 a5b6 g1h1'), cp(-598, 'e3c5 d8a5 c5f8 a5b6 g1h1'), 'Best');
const NF3 = { ...ctx('rnbqkbnr/pp2pppp/3p4/2p5/2B1P3/8/PPPP1PPP/RNBQK1NR w KQkq - 0 3', '', cp(5, 'g1f3 g8f6 b1c3 e7e6 d2d4 c5d4 f3d4 a7a6'), undefined), moveUci: undefined } as ClaimContext;
const QXE4 = ctx('r1b1kb1r/ppp2Npp/5n2/4p3/2Bn4/1P6/P1PP1PqP/RNBQKR2 b Qkq - 1 9', 'g2e4', cp(-300, 'g2e4 d1e2 e4e2 c4e2 e8f7 e2c4 f7e8 b1c3'), cp(-300, 'd1e2 e4e2 c4e2 e8f7 e2c4 f7e8 b1c3 d4f3'), 'Best');
describe('true sentences stay', () => {
  it.each([
    ['promotion threat', THREAT, 'Black now has the threat of bxa1=Q.'],
    ['promotion reply', REPLY, "After Rxc1, Black's best reply is bxc1=Q+."],
    ['opened line', BF4, 'White simply plays Bf4 to defend the rook.'],
    ['king takes back', BXF7, 'The move Bxf7+ is a mistake because the black king simply captures the bishop.'],
    ['taking as subject', RXF7, 'Although Bxd5 is technically the best move, taking the rook is also excellent.'],
    ['discovered attack', DXE5, 'dxe5 creates a discovered attack on the white queen.'],
    ['developing as subject', NF3, 'While White has a check with Bb5+, developing the knight first is more important.'],
    ['queens traded', QXE4, 'Black can then trade queens safely.'],
  ])('%s', (_n, c, s) => expect(drops(c, s)).toEqual([]));
  it.each([
    [BF4, 'White simply plays Bf4 to defend the pawn on g2.'],
    [BXF7, 'The move Bxf7+ is strong because it captures the bishop.'],
    [RXF7, 'Although Bxd5 is technically the best move, taking the queen is also excellent.'],
    [DXE5, 'dxe5 creates a discovered attack on the white rook.'],
    [NF3, 'Bb5+, developing the knight, is good.'],
  ])('false one still falls %#', (c, s) => expect(drops(c as ClaimContext, s as string)).toEqual([s]));
  it('knows the phase, the bishop pair and who should win', () => {
    const pawns = ctx('8/5k2/8/3P4/8/8/5K2/8 w - - 0 50', 'f2e3', cp(600, 'f2e3 f7e7'), cp(600, 'f7e7 e3e4'), 'Good');
    expect(drops(pawns, 'Ke3 is good. This is a middlegame.')).toEqual(['This is a middlegame.']);
    expect(drops(pawns, 'Ke3 is good. This is an endgame.')).toEqual([]);
    expect(drops(BF4, 'Qd3 is a blunder. This is still a middlegame.')).toEqual([]);
    expect(drops(pawns, 'Ke3 is good. White gets the bishop pair.')).toEqual(['White gets the bishop pair.']);
    expect(drops(pawns, 'Ke3 is good. Black should win this.')).toEqual(['Black should win this.']);
    expect(drops(pawns, 'Ke3 is good. White should win this.')).toEqual([]);
  });
  it('checks the second attacked piece too', () => {
    const g3 = ctx('2r2rk1/pp3p2/7p/5QpP/4Pb2/3R4/P4PP1/6K1 b - - 0 25', 'c8e8', cp(352, 'c8c1 d3d1 c1d1'), cp(474, 'g2g3 f4c7 d3d7 e8e5'), 'Blunder');
    const both = 'White replies with g3, attacking both the bishop and queen simultaneously.';
    expect(drops(g3, both)).toEqual([both]);
    expect(drops(g3, 'White replies with g3, attacking the bishop and the pawns stay safe.')).toEqual([]);
    const fork = ctx('5rk1/p4ppp/bp3q2/3p1N2/1P2r1Q1/P3P3/5PPP/R3R1K1 w - - 0 21', 'g4h5', cp(40, 'g4f3 a6c4'), cp(-420, 'g7g6 h5g4 g6f5'), 'Blunder');
    expect(drops(fork, 'Black replies with g6 to attack the queen and knight at once.')).toEqual([]);
  });
  it('checks which piece "this move" is about', () => {
    const mate = ctx('r1bqkbnr/pp1npppp/2p5/8/3PN3/8/PPP1QPPP/R1B1KBNR b KQkq - 2 5', 'g8f6', cp(40, 'd7f6 e4f6 e7f6'), { fen: '', pvs: [{ score: { type: 'mate', value: 1 }, moves: ['e4d6'] }] }, 'Blunder');
    const lead = 'The move Ngf6 is a blunder because it ignores the immediate threat of Nd6 checkmate.';
    const pawn = 'White can deliver instant victory with this pawn move.';
    expect(drops(mate, `${lead} ${pawn} The best move is Ndf6.`)).toEqual([pawn]);
    expect(drops(mate, `${lead} White can deliver instant victory with this knight move.`)).toEqual([]);
    expect(drops(mate, `${lead} The e7 pawn is pinned. This pawn move is illegal.`)).toEqual([]);
  });
  // Found by the reviewers of the blind test of December 25
  it('knows that one move cannot attack pieces of both sides', () => {
    const a5 = ctx('rr4k1/2q2pb1/p1pNb2p/2Pnp1p1/8/5B2/P2B1PPP/2QRR1K1 b - - 2 28', 'a6a5', cp(20, 'c7e7 f3e4 e6g4 h2h4'), cp(60, 'h2h4 f7f6 c1c2 c7d7 h4g5 h6g5'), 'Good');
    const own = 'White will likely respond with h4 to challenge the g5 pawn and the d2 bishop.';
    expect(drops(a5, own)).toEqual([own]);
    expect(drops(a5, 'White looks at the g5 pawn and the d2 bishop.')).toEqual([]);
  });
  it('lets a move fail to protect something', () => {
    const nd2 = ctx('4k3/5p2/R4p2/1P2p2p/2n3rP/6P1/5PK1/8 b - - 0 43', 'c4d2', cp(-300, 'e8e7 a6a7 e7e6'), cp(-150, 'a6f6 g4b4 f6f5'), 'Mistake');
    expect(drops(nd2, 'The move Nd2 is a mistake because it fails to protect the f6 pawn effectively.')).toEqual([]);
    const no = 'The move Nd2 is a good move to protect the f6 pawn.';
    expect(drops(nd2, no)).toEqual([no]);
  });
  it('knows which captures were possible', () => {
    const ne4 = ctx('3rk3/3n4/5n2/8/3b4/8/3B1P2/4K3 b - - 0 15', 'f6e4', cp(-300, 'd4f2 e1f2'), cp(-300, 'e1e2 e4d2'), 'Inaccuracy');
    const no = 'The move Ne4 is an inaccuracy because it fails to capture the undefended bishop on d2.';
    expect(drops(ne4, no)).toEqual([no]);
    expect(drops(ne4, 'The move Ne4 is an inaccuracy because it fails to capture the pawn on f2.')).toEqual([]);
  });
  it('reads "already" as before the move or right after it', () => {
    const bxh6 = ctx('4k3/8/7n/6B1/8/8/PP6/4K3 w - - 0 1', 'g5h6', cp(500, 'g5h6 e8d7'), cp(500, 'e8d7 h6e3'), 'Best');
    const knight = 'White is already up a knight.';
    expect(drops(bxh6, knight)).toEqual([knight]);
    expect(drops(bxh6, 'White is already up a bishop.')).toEqual([]);
    expect(drops(bxh6, 'White is already ahead in piece development.')).toEqual([]);
  });
  it.each([
    // The king has other squares, and other moves are legal
    ['White must play Nb7+.', 'White should play Nb7+.'],
    ['This check forces the black king to move to e7 to escape the check.', 'This check forces the black king to move.'],
    ['Nb7+ is strong. Black must move the king to e7 to escape the check.', 'Nb7+ is strong. Black should move the king to e7 to escape the check.'],
    ['Black must be careful.', 'Black must be careful.'],
    ['Black must bring the king to safety.', 'Black must bring the king to safety.'],
  ])('weakens "%s"', (said, shown) => {
    const nb7 = ctx('3k4/8/3N4/8/8/8/8/4K3 w - - 0 1', 'd6b7', cp(0, 'd6b7 d8e7'), cp(0, 'd8e7 b7c5'), 'Best');
    expect(createClaimGuard(nb7)!.check(said, true).text).toBe(shown);
  });
  it('keeps "must" for the only legal move, and "exchange" for a trade', () => {
    const nxe5 = ctx('4k3/8/3p4/4n3/8/5N2/8/4K3 w - - 0 1', 'f3e5', cp(0, 'f3e5 d6e5'), cp(0, 'd6e5 e1e2'), 'Best');
    const shown = (c: ClaimContext, text: string) => createClaimGuard(c)!.check(text, true).text;
    expect(shown(nxe5, 'White plays Nxe5. This exchange leaves fewer pieces.')).toBe('White plays Nxe5. This exchange leaves fewer pieces.');
    const hangs = ctx('4k3/8/8/4n3/8/5N2/8/4K3 w - - 0 1', 'f3e5', cp(300, 'f3e5 e8e7'), cp(300, 'e8e7 e1e2'), 'Best');
    expect(shown(hangs, 'White plays Nxe5. This exchange leaves fewer pieces.')).toBe('White plays Nxe5. This leaves fewer pieces.');
    const forced = ctx('k7/8/8/8/8/8/r6P/7K b - - 0 1', 'a2a1', cp(-500, 'a2a1 h1g2'), cp(-500, 'h1g2 a1a2'), 'Best');
    expect(shown(forced, 'White must move the king to g2.')).toBe('White must move the king to g2.');
  });
  // Judged by hand, from sentences that an earlier version removed
  it.each([
    [ctx('r2qkb1r/1bp1npp1/p1np3p/1p2p3/4P3/PB1PBN2/1PP2PPP/RN1Q1RK1 b kq - 1 9', 'f7f5', cp(47, 'd6d5 a3a4 b5b4 a4a5 d5d4 e3d2 e7g6 c2c3 f8d6 c3d4'), cp(286, 'f3h4 g7g6 e4f5 g6f5 d1h5 e8d7 h4f5 d7c8 b1c3 c8b8'), 'Mistake'), 'It keeps the position balanced while f5 gives White an advantage.'],
    [ctx('3R1rk1/6p1/pp3n1p/2p1B3/P1Q5/1P3bPq/5P1P/4R1K1 b - - 7 29', 'f6d5', cp(-480, 'g8h7 c4d3 f6e4 d3f3 f8f3 e1e4 h3f5 e4f4 f3f4 g3f4'), cp(463, 'd8f8 g8f8 c4f1 h3f5 f1a6 f5h3 a6f1 h3f5 f1c4 f5h3'), 'Blunder'), 'This blunder changes the game from a win for Black to a win for White.'],
    [ctx('8/7k/3R3b/3p4/3n1Ppp/1P6/P2Br1PP/5K2 b - - 1 33', 'e2d2', cp(-652, 'e2d2 d6d7 h7g8 f1e1'), cp(-652, 'd6d7 h7g8 f1e1'), 'Best'), 'The extra material makes it very hard for White to fight back.'],
    [ctx('r1b1kbr1/p3p2p/2p5/2Q3B1/3p2q1/3P4/PPP2PPP/RN3RK1 w q - 1 13', 'f1e1', cp(593, 'c5c6 g4d7 c6a8 g8g5 b1d2 f8h6 f2f4 g5g6 a8f3 h6f4'), cp(323, 'c8d7 h2h4 e7e6 c5e5 h7h6 f2f3 g4h5 g2g4 h5f7 g5f4'), 'Mistake'), 'White is already up two pawns, but Qxc6+ makes the lead much bigger.'],
    [ctx('r6r/p1k2p2/2nb2bp/4p3/2p5/2N2N2/1P2BPPP/R2Q1RK1 w - - 0 18', 'a1a6', cp(1347, 'c3b5 c7b6 d1d6 a8c8 f3e5 h8e8 e5c4 b6b5 d6d5 b5b4'), cp(1244, 'a8c8 c3b5 c7b7 b5d6 b7a6 e2c4 a6b6'), 'Good'), 'This rook lift directly attacks the black knight on c6, creating immediate tactical pressure.'],
    [ctx('r1bqkb1r/ppp1pppp/2n2n2/3p4/3P1B2/2N5/PPP1PPPP/R2QKBNR w KQkq - 4 4', 'c3b5', cp(71, 'c3b5 e7e5 f4e5 c6e5 d4e5 a7a6 b5c3 d5d4 e5f6 d4c3'), cp(71, 'e7e5 f4e5 c6e5 d4e5 a7a6 b5c3 d5d4 e5f6 d4c3 d1d8'), 'Best'), 'White keeps a slight advantage by threatening a fork on c7.'],
    [ctx('r2q1rk1/p2p2bp/1p1nPnp1/2p2p2/2P2P2/1PN1P1P1/PB2N1bP/1R1Q1RK1 w - - 0 15', 'd1d6', cp(462, 'd1d6 d7e6 d6d8 a8d8 g1g2 f6g4 b2c1 d8d3 h2h3 g4e3'), cp(462, 'd7e6 d6d8 a8d8 g1g2 f6g4 b2c1 d8d3 h2h3 g4e3 c1e3'), 'Only move'), 'Other options like e7 lead to an equal game.'],
    [ctx('r1bqk1nr/ppp2ppp/2n5/4P3/1b1p4/2N2N2/PP2BPPP/R1BQK2R w KQkq - 0 8', 'd1a4', cp(-133, 'a2a3 b4a5 b2b4 d4c3 d1d8 e8d8 b4a5 c6a5 c1g5 g8e7'), cp(-367, 'd4c3 e1g1 c8d7 f1d1 d8c8 b2c3'), 'Mistake'), 'The best move is a3, which forces the bishop back and keeps the position more balanced despite Black still holding an advantage.'],
    [ctx('r3k2r/pp1nbppp/2pp1n2/q3p3/3PPPb1/2NBBN2/PPP3PP/R2Q1RK1 w kq - 6 9', 'h2h3', cp(103, 'h2h3 g4h5 g1h1 e5f4 e3f4'), cp(103, 'g4h5 g1h1 e5f4 e3f4'), 'Best'), 'The position remains balanced with equal material, but White holds a slight advantage.'],
    [ctx('rn3rk1/pp2bppp/2pq4/4p2b/2B3n1/P1NPBN1P/1PP2P2/R2Q1RK1 w - - 0 12', 'd1c1', cp(312, 'h3g4 h5g4 c3e4 d6c7 g1g2 b7b5 c4a2 c6c5 f1h1 b8c6'), cp(-215, 'g4f6 f3h4 f6d5 c4d5 c6d5 h4f5'), 'Blunder'), 'This passive choice allows Black to equalize and take control.'],
    [ctx('r3kbnr/1p3pp1/p1n1p2p/q2pP3/3P3B/P2Q1N1P/2pN1PP1/R3K2R b KQkq - 0 14', 'c2c1q', cp(-650, 'a5a3 d3a3 f8a3 d2b3 a3b4 e1e2 g7g5 h4g3'), cp(-439, 'a1c1 a5a3 d2b3 a3b4 e1e2 g7g5 h4g3 b4b5 d3b5 a6b5'), 'Inaccuracy'), 'The move Qxa3 is far superior because it wins an extra pawn immediately.'],
    [ctx('r2q1rk1/p4pbp/1p4p1/n1p5/P7/4PN2/1P3PPP/R1BQ1RK1 b - - 0 20', 'a8c8', cp(-312, 'd8d1 f1d1 a8d8 c1d2 g7b2 a1a2 a5c4 d1b1 c4d2 b1b2'), cp(-111, 'd1c2 c5c4 f1d1'), 'Mistake'), 'Playing Rc8 only makes Black slightly better, whereas taking the queen secures a winning edge in this middlegame.'],
    [ctx('4Q3/6pk/p1nq2rp/1p1b4/3P4/P1P3PP/1P4P1/4RRK1 b - - 0 29', 'c6d4', cp(-541, 'd6g3 f1f2 d5g2 e8g6 g3g6 f2g2 g6f7 g1h2 f7f4 h2h1'), cp(91, 'e8e5 d4c6 e5d6 g6d6 e1d1 d6d7 f1f8 c6e5 f8f5'), 'Blunder'), 'By choosing Qxg3, Black maintains a winning position rather than letting White equalize.'],
    [ctx('r1bqk2r/ppp2ppp/2n1pn2/2bp4/4P3/3P1NP1/PPPN1PBP/R1BQK2R b KQkq - 2 6', 'd5e4', cp(-23, 'd5e4 d3e4 e6e5 c2c3 a7a5 d1e2 a5a4 d2c4 d8e7 e1g1'), cp(-23, 'd3e4 e6e5 c2c3 a7a5 d1e2 a5a4 d2c4 d8e7 e1g1 e8g8'), 'Best'), 'The resulting position remains equal with no material advantage for either side.'],
  ])('judged true %#', (c, s) => expect(drops(c as ClaimContext, s as string)).toEqual([]));
  it.each([
    [ctx('r1bq1rk1/ppbnnppp/2p1p3/P2pP3/1P1P4/2P2N2/4BPPP/RNBQ1RK1 w - - 1 11', 'c3c4', cp(169, 'f1e1 f7f6 e2d3 d8e8 b1d2 f6e5 f3e5 d7e5 d4e5 b7b6'), cp(107, 'f7f6 e5f6 d7f6 b1d2 c8d7 f1e1 d7e8 a5a6 b7a6 a1a6'), 'Inaccuracy'), 'Black replies with f6, which attacks the e5 pawn and the c7 bishop simultaneously.'],
    [ctx('r2qkb1r/pp1b1ppp/2nppn2/1B6/3NP3/5P2/PPP3PP/RNBQK2R w KQkq - 0 8', 'c1e3', cp(-32, 'd4c6 d7c6 d1e2 f8e7 b1c3 e8g8 c1e3 c6b5 e2b5 d8b8'), cp(-67, 'd6d5 e1g1 d8b6 b5c6 b7c6 e4e5 f6g8 e3f2 c6c5 d4b3'), 'Good'), 'Black responds best with d5, which attacks the e4 pawn and the f6 knight simultaneously.'],
    [ctx('rn2kbnr/ppp3pp/8/4qbB1/4N3/6P1/PPP3BP/R2QK1NR b KQkq - 1 10', 'h7h6', cp(-14, 'b8c6 d1e2 c6d4 g1f3 e5a5 g5d2 d4e2 d2a5 f5e4 e1e2'), cp(531, 'd1d8 e8f7 e1c1 f5e4 d1f1 g8f6 g5f6 g7f6 g2e4 b8c6'), 'Blunder'), 'Black loses the advantage and the game becomes lost.'],
    [ctx('r1bqkb1r/ppp2ppp/2n2n2/3pp3/4P3/2PP3N/PP3PPP/RNBQKB1R w KQkq - 3 5', 'd1c2', cp(-109, 'b1d2 f8c5 f1e2 c8h3 g2h3 d8d7 e1g1 e8g8 b2b4'), cp(-156, 'f8c5 b1d2 a7a5 f1e2 c8h3 g2h3 a5a4 e1g1 e8g8 g1h1'), 'Good'), 'The position stays balanced with White holding a slight edge in safety.'],
    [ctx('rnbq1bnr/pp1kpppp/2pp4/8/2PP4/2N2N2/PP2PPPP/R1BQKB1R b KQ - 1 4', 'd7e8', cp(178, 'd7e8 h2h3 c8f5 e2e4 f5g6 d1b3 d8b6 b3c2 g8f6 f1d3'), cp(178, 'h2h3 c8f5 e2e4 f5g6 d1b3 d8b6 b3c2 g8f6 f1d3 e7e6'), 'Best'), 'The position stays balanced despite White having a slight edge.'],
    [ctx('r1b1kb1r/pp3ppp/4p3/3qn3/8/8/PPPP2PP/RNBQK1NR w KQkq - 0 9', 'd1e2', cp(-164, 'd1e2 c8d7 b1c3 d5d4 d2d3 d7c6 g1f3 e5f3 g2f3 d4h4'), cp(-164, 'c8d7 b1c3 d5d4 d2d3 d7c6 g1f3 e5f3 g2f3 d4h4 e1d1'), 'Best'), 'Although Black remains clearly better after this exchange, the position stays balanced with equal material.'],
  ])('judged false %#', (c, s) => expect(drops(c as ClaimContext, s as string)).toEqual([s]));
});
